// All values used as FFmpeg options originate here. File paths come from the host-side file registry.
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'ts', 'mpg', 'mpeg'];
const RATIOS = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:3': [4, 3] };
const CORNERS = { tr: 'W-w-12:12', tl: '12:12', br: 'W-w-12:H-h-12', bl: '12:H-h-12' };
const QUALITY = { small: 29, balanced: 24, clear: 19 };

function choice(value, allowed, name) {
  if (!allowed.includes(value)) throw Error('不支持的' + name);
  return value;
}

function seconds(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 86400)
    throw Error(name + '应介于 0 至 86400 秒之间');
  return Math.round(value * 1000) / 1000;
}

function normalize(input) {
  const format = choice(input.format, ['mp4', 'mov', 'mkv', 'webm', 'gif', 'jpg'], '输出格式');
  const duration = seconds(input.duration ?? 0, '截取时长');
  if (format === 'gif' && (duration === 0 || duration > 60)) throw Error('动图时长须大于 0 且不超过 60 秒');
  const watermark = input.watermark ?? false;
  if (typeof watermark !== 'boolean') throw Error('水印设置无效');
  return {
    format, watermark, duration,
    start: seconds(input.start ?? 0, '起始位置'),
    quality: choice(input.quality ?? 'balanced', Object.keys(QUALITY), '画质'),
    crop: choice(input.crop ?? 'keep', ['keep', ...Object.keys(RATIOS)], '裁切比例'),
    width: choice(input.width ?? 0, [0, 320, 480, 720, 1280, 1920], '输出尺寸'),
    fps: choice(input.fps ?? 12, [8, 12, 16, 24], '帧率'),
    position: choice(input.position ?? 'br', Object.keys(CORNERS), '水印位置')
  };
}

function filters(r) {
  const chain = [];
  if (r.format === 'gif') chain.push('fps=' + r.fps);
  if (r.crop !== 'keep') {
    const [w, h] = RATIOS[r.crop];
    chain.push("crop='trunc(min(iw,ih*" + w + "/" + h + ")/2)*2':'trunc(min(ih,iw*" + h + "/" + w + ")/2)*2'");
  }
  if (r.width) chain.push("scale='trunc(min(iw," + r.width + ")/2)*2':-2:flags=lanczos");
  else chain.push('pad=ceil(iw/2)*2:ceil(ih/2)*2');
  let graph = '[0:v:0]' + chain.join(',');
  if (r.watermark) {
    // Scale relative to the cropped video, with room for the fixed margin on small frames.
    graph += "[base];[1:v:0][base]scale2ref=w='max(2,trunc(iw*0.18/2)*2)':h=ow/mdar[wm][frame];" +
      '[frame][wm]overlay=' + CORNERS[r.position] + ':eof_action=repeat';
  }
  if (r.format === 'gif') {
    graph += ',split[p][frames];[p]palettegen=stats_mode=single[pal];[frames][pal]paletteuse=dither=bayer:new=1';
  }
  return graph + '[out]';
}

function command(r, source, dest, logo, runtime = process) {
  const args = ['-nostdin', '-hide_banner', '-n', '-abort_on', 'empty_output_stream', '-filter_complex_threads', '2'];
  if (r.start) args.push('-ss', String(r.start));
  // Restrict inputs to local video containers. A renamed playlist must not fetch nested URLs.
  args.push('-protocol_whitelist', 'file', '-format_whitelist', 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,flv,asf,mpegts,mpeg', '-i', source);
  if (r.watermark) {
    if (!logo) throw Error('请先选择一张水印图片');
    args.push('-protocol_whitelist', 'file', '-f', 'image2', '-pattern_type', 'none', '-i', logo);
  }
  args.push('-filter_complex', filters(r), '-map', '[out]', '-map_metadata', '-1', '-map_chapters', '-1');
  if (r.format !== 'jpg' && r.duration) args.push('-t', String(r.duration));
  if (r.format === 'jpg') {
    args.push('-frames:v', '1', '-q:v', '2', '-f', 'image2', '-update', '1');
  } else if (r.format === 'gif') {
    args.push('-loop', '0');
  } else {
    args.push('-map', '0:a:0?', '-pix_fmt', 'yuv420p');
    const crf = QUALITY[r.quality];
    if (r.format === 'webm') {
      // ZTools' bundled macOS arm64 build can crash in vp9_block_error_sve (SIGILL).
      // Select WebM's VP8 encoder up front instead of crashing then retrying every item.
      const useVP8 = runtime.platform === 'darwin' && runtime.arch === 'arm64';
      args.push('-c:v', useVP8 ? 'libvpx' : 'libvpx-vp9', '-crf', String(crf + 7),
        '-b:v', '0', '-cpu-used', '4', '-c:a', 'libopus');
    } else {
      args.push('-c:v', 'libx264', '-crf', String(crf), '-preset', 'fast', '-c:a', 'aac');
      if (r.format !== 'mkv') args.push('-movflags', '+faststart');
    }
    args.push('-b:a', '128k');
  }
  return [...args, dest];
}

module.exports = { VIDEO_EXTENSIONS, normalize, command };
