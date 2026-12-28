#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""PDF -> Markdown，保留公式，图片落盘为独立文件。

用法:
    python pdf2md.py paper.pdf                     # MinerU standard（公式最准，慢）
    python pdf2md.py paper.pdf --tier basic        # 快 7 倍，公式偶有错字
    python pdf2md.py paper.pdf --fast              # PyMuPDF4LLM，秒出，但不产 LaTeX

产物:
    <out>/<stem>.md
    <out>/images/fig3.jpg ...
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

# ---------------------------------------------------------------- 常量

DATA_URI_RE = re.compile(
    r"!\[(?P<alt>[^\]]*)\]\(\s*data:image/(?P<fmt>[A-Za-z0-9.+-]+);base64,"
    r"(?P<data>[A-Za-z0-9+/=\s]+?)\s*\)",
    re.S,
)
HTML_IMG_RE = re.compile(
    r"<img\b(?P<pre>[^>]*?)\bsrc=\"(?P<src>data:image/[A-Za-z0-9.+-]+;base64,"
    r"[A-Za-z0-9+/=\s]+?)\"(?P<post>[^>]*)>",
    re.S,
)
CAPTION_RE = re.compile(r"(Fig(?:ure)?\.?\s*\d+[a-zA-Z]?)", re.I)
FOOTNOTE_SPAN_RE = re.compile(
    r"<small><span class=\"docvortex-page-footnote\"[^>]*>(?P<text>.*?)</span></small>",
    re.S,
)

MAGIC = [
    (b"\x89PNG", "png"),
    (b"\xff\xd8\xff", "jpg"),
    (b"GIF8", "gif"),
    (b"BM", "bmp"),
]


# ---------------------------------------------------------------- 工具函数


def die(msg: str, code: int = 2) -> "NoReturn":
    print(f"错误: {msg}", file=sys.stderr)
    raise SystemExit(code)


def sniff_ext(raw: bytes) -> str:
    for magic, ext in MAGIC:
        if raw.startswith(magic):
            return ext
    if raw[:12].startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "webp"
    head = raw[:200].lstrip().lower()
    if head.startswith(b"<svg") or b"<svg" in head:
        return "svg"
    return "bin"


def find_exe(name: str) -> str | None:
    """优先找当前环境：venv 在 Scripts/，conda 在环境根目录/。"""
    exe = Path(sys.executable)
    fname = name + (".exe" if os.name == "nt" else "")
    for cand in (exe.parent / fname, exe.parent / "Scripts" / fname):
        if cand.exists():
            return str(cand)
    return shutil.which(name)


def split_caption(text: str) -> tuple[str, str]:
    """从 `Fig. 3. xxx` 里取出 (fig3, 标题)。标题只取同一行。"""
    m = CAPTION_RE.search(text)
    if not m:
        return "", ""
    num = re.search(r"\d+[a-zA-Z]?", m.group(1)).group(0)
    line = text[m.end():].split("\n", 1)[0]
    caption = re.sub(r"^[\s.。:：]+", "", line).strip()
    return f"fig{num.lower()}", caption[:160]


# ---------------------------------------------------------------- 后端


def run_mineru(pdf: Path, outdir: Path, tier: str) -> None:
    exe = find_exe("mineru-kit")
    if not exe:
        die(
            "找不到 mineru-kit。安装方式（用 uv，pip 会在 uvicorn 版本回溯上卡死）：\n"
            '  pip install uv -i https://pypi.tuna.tsinghua.edu.cn/simple\n'
            f'  uv pip install --python "{sys.executable}" mineru '
            "-i https://pypi.tuna.tsinghua.edu.cn/simple\n"
            "  mineru-kit models download --tier standard"
        )
    cmd = [exe, "parse", str(pdf), "-o", str(outdir), "-f", "markdown", "--tier", tier]
    print(f"[1/3] MinerU ({tier}) 解析中，纯 CPU 约 8s/页(basic)、60s/页(standard) ...")
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    proc = subprocess.run(cmd, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "")[-1500:]
        die(f"MinerU 失败 (exit {proc.returncode})\n{tail}")


def run_pymupdf(pdf: Path, outdir: Path) -> None:
    exe = find_exe("pymupdf4llm")
    if not exe:
        die(
            "找不到 pymupdf4llm。安装：\n"
            "  pip install pymupdf4llm==1.28.2 -i https://pypi.tuna.tsinghua.edu.cn/simple"
        )
    print("[1/3] PyMuPDF4LLM 解析中（秒级，但不产出 LaTeX 公式）...")
    proc = subprocess.run(
        [exe, str(pdf), "--out", str(outdir), "--layout", "--write-images"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if proc.returncode != 0:
        die(f"pymupdf4llm 失败 (exit {proc.returncode})\n{(proc.stderr or '')[-1500:]}")


def locate_markdown(outdir: Path, stem: str) -> Path:
    cands = sorted(outdir.rglob("*.md"), key=lambda p: p.stat().st_size, reverse=True)
    if not cands:
        die(f"后端没有产出 markdown，检查 {outdir}")
    exact = [p for p in cands if p.stem == stem]
    return exact[0] if exact else cands[0]


# ---------------------------------------------------------------- 后处理


PROSE_RE = re.compile(r"[a-z]{3,}[,.!?]\s+[A-Z]|\n\n[A-Z][a-z]{3,}\s")
SUBLABEL_RE = re.compile(r"\(([a-h])\)")


def plan_names(md: str, matches: list[re.Match]) -> tuple[list[str], list[str]]:
    """把连续的图片划成图组，同一组共用 Fig. N 的编号。

    只有在「图数 == 子图标签数」时才加 a/b/c 后缀；否则说明 MinerU 把多个
    面板裁成了一张，硬套字母会和图注对不上，改用 _1/_2 后缀。
    """
    names = [""] * len(matches)
    caps = [""] * len(matches)
    i = 0
    while i < len(matches):
        j = i
        # 向后吞并：图片之间只能是“(a) K=1”这类短标签；
        # 一旦间隔里出现下一张图的 Fig. 标题，说明上一张图已经结束。
        while j + 1 < len(matches):
            gap = md[matches[j].end(): matches[j + 1].start()]
            if len(gap) >= 240 or PROSE_RE.search(gap) or CAPTION_RE.search(gap):
                break
            j += 1
        tail = md[matches[j].end(): matches[j].end() + 320]
        m = CAPTION_RE.search(tail)
        base = cap = ""
        if m and not PROSE_RE.search(tail[:m.start()]):
            base, cap = split_caption(tail[m.start():])
        if base:
            span = md[matches[i].start(): matches[j].end() + 320]
            n_panels = j - i + 1
            n_labels = len(SUBLABEL_RE.findall(span))
            if n_panels == 1:
                names[i] = base
            elif n_panels == n_labels:
                for k in range(i, j + 1):
                    names[k] = f"{base}{chr(ord('a') + k - i)}"
            else:
                for k in range(i, j + 1):
                    names[k] = f"{base}_{k - i + 1}"
            for k in range(i, j + 1):
                caps[k] = cap
        i = j + 1
    return names, caps


def extract_images(md: str, md_dir: Path, img_dir: Path) -> tuple[str, list[dict]]:
    """把 base64 内嵌图片写成独立文件，返回 (新文本, 清单)。"""
    img_dir.mkdir(parents=True, exist_ok=True)
    used: dict[str, str] = {}      # sha1 -> 相对路径
    counters: dict[str, int] = {}  # 重名计数
    records: list[dict] = []

    matches = list(DATA_URI_RE.finditer(md))
    names, caps = plan_names(md, matches)

    class _Ev:
        __slots__ = ("raw", "fmt", "alt", "name", "cap")

    events: list[tuple[int, int, _Ev]] = []
    for idx, m in enumerate(matches):
        try:
            raw = base64.b64decode(re.sub(r"\s+", "", m.group("data")), validate=True)
        except Exception:
            continue
        ev = _Ev()
        ev.raw, ev.fmt, ev.alt, ev.name, ev.cap = (
            raw, m.group("fmt"), m.group("alt"), names[idx], caps[idx]
        )
        events.append((m.start(), m.end(), ev))

    def save(ev: "_Ev") -> str:
        digest = hashlib.sha1(ev.raw).hexdigest()
        if digest in used:
            return used[digest]
        ext = sniff_ext(ev.raw)
        if ext == "bin":
            ext = {"jpeg": "jpg"}.get(ev.fmt.lower(), ev.fmt.lower())
            ext = re.sub(r"[^a-z0-9]", "", ext) or "bin"

        name = ev.name or f"img{len(records) + 1:03d}"
        counters[name] = counters.get(name, 0) + 1
        fname = f"{name}.{ext}" if counters[name] == 1 else f"{name}_{counters[name]}.{ext}"

        (img_dir / fname).write_bytes(ev.raw)
        rel = f"{img_dir.name}/{fname}"
        used[digest] = rel
        records.append({
            "file": fname, "bytes": len(ev.raw), "ext": ext,
            "caption": ev.cap or ev.alt.strip(), "dedup": False,
        })
        return rel

    # 正向替换，保持记录顺序 = 文档顺序
    parts: list[str] = []
    pos = 0
    for start, end, ev in events:
        rel = save(ev)
        label = ""
        mm = re.match(r"fig(\d+)([a-z]?)", ev.name)
        if mm:
            label = f"Fig. {mm.group(1)}{mm.group(2)}"
        parts.append(md[pos:start])
        parts.append(f"![{label}]({rel})")
        pos = end
    parts.append(md[pos:])
    md = "".join(parts)

    # 2) 裸 <img src="data:..."> HTML
    def repl_html(m: re.Match) -> str:
        try:
            raw = base64.b64decode(
                re.sub(r"\s+", "", m.group("src").split("base64,", 1)[1]), validate=True
            )
        except Exception:
            return m.group(0)
        ev = _Ev()
        ev.raw, ev.fmt, ev.alt, ev.name, ev.cap = raw, "png", "", "", ""
        rel = save(ev)
        return f'<img{m.group("pre")}src="{rel}"{m.group("post")}>'

    md = HTML_IMG_RE.sub(repl_html, md)
    return md, records


def clean_footnotes(md: str) -> str:
    """docvortex 的脚注 span 去掉标签，保留文字。"""
    return FOOTNOTE_SPAN_RE.sub(lambda m: m.group("text").strip(), md)


def stats(md: str) -> dict:
    return {
        "display_eq": len(re.findall(r"^\s*\$\$", md, re.M)) // 2,
        "inline_eq": len(re.findall(r"(?<!\$)\$[^$\n]{2,120}\$(?!\$)", md)),
        "latex_cmd": len(re.findall(r"\\(?:frac|sum|mathbf|mathcal|mathrm|sigma|theta|left|begin)", md)),
        "tables": len(re.findall(r"^\s*\|.*\|\s*$", md, re.M)),
        "images": len(re.findall(r"!\[[^\]]*\]\((?!#)", md)),
        "leftover_base64": md.count("data:image"),
    }


# ---------------------------------------------------------------- 主流程


def main() -> int:
    ap = argparse.ArgumentParser(description="PDF -> Markdown，保留公式，图片落盘")
    ap.add_argument("pdf", help="输入 PDF")
    ap.add_argument("-o", "--out", help="输出目录（默认 ./<stem>_md）")
    ap.add_argument("--tier", default="standard", choices=["flash", "basic", "standard", "advanced"],
                    help="MinerU 档位：standard 公式最准，basic 快 7 倍（默认 standard）")
    ap.add_argument("--fast", action="store_true", help="改用 PyMuPDF4LLM：秒级，但公式不转 LaTeX")
    ap.add_argument("--raw", action="store_true", help="不做脚注等轻量清理")
    args = ap.parse_args()

    pdf = Path(args.pdf).expanduser().resolve()
    if not pdf.is_file():
        die(f"文件不存在: {pdf}")
    stem = pdf.stem
    outdir = Path(args.out).expanduser().resolve() if args.out else pdf.parent / f"{stem}_md"
    outdir.mkdir(parents=True, exist_ok=True)

    if args.fast:
        run_pymupdf(pdf, outdir)
    else:
        run_mineru(pdf, outdir, args.tier)

    src = locate_markdown(outdir, stem)
    # 后端可能把图片写在 markdown 同级的 images/ 里；统一挪到 outdir/images
    src_imgs = src.parent / "images"
    dst_imgs = outdir / "images"
    if src_imgs.is_dir() and src_imgs.resolve() != dst_imgs.resolve():
        dst_imgs.mkdir(parents=True, exist_ok=True)
        for p in src_imgs.iterdir():
            shutil.move(str(p), str(dst_imgs / p.name))
        shutil.rmtree(src_imgs, ignore_errors=True)
    md = src.read_text(encoding="utf-8", errors="replace")

    print("[2/3] 提取 base64 图片 -> 独立文件 ...")
    md, imgs = extract_images(md, src.parent, outdir / "images")
    if not args.raw:
        md = clean_footnotes(md)

    final_md = outdir / f"{stem}.md"
    final_md.write_text(md, encoding="utf-8")
    if src != final_md:
        src.unlink()
    if src.parent != outdir:
        shutil.rmtree(src.parent, ignore_errors=True)

    print("[3/3] 校验 ...")
    s = stats(md)
    ok = True
    if s["leftover_base64"]:
        print(f"  ✗ 仍有 {s['leftover_base64']} 处未清理的 base64", file=sys.stderr)
        ok = False
    if not args.fast and s["latex_cmd"] == 0:
        print("  ! 全文 0 个 LaTeX 命令 —— 这份 PDF 可能没有公式，或引擎识别失败", file=sys.stderr)

    total = sum(i["bytes"] for i in imgs)
    print(f"\n输出: {final_md}")
    print(f"  行间公式 {s['display_eq']} 段 | 行内公式 {s['inline_eq']} 处 | "
          f"LaTeX 命令 {s['latex_cmd']} 个")
    print(f"  表格行 {s['tables']} | 图片 {s['images']} 张"
          f"（本次从 base64 解出 {len(imgs)} 张，{total / 1024:.0f} KB）-> {outdir / 'images'}")
    if imgs:
        for i in imgs[:8]:
            print(f"    - {i['file']:<14} {i['bytes'] / 1024:7.1f} KB  {i['caption'][:60]}")
        if len(imgs) > 8:
            print(f"    ... 其余 {len(imgs) - 8} 张")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
