#!/usr/bin/env python3
"""Intercept Command-V while PasteboardPro has a queued paste item.

The parent process decides whether each event should pass through or be replaced.
This helper is intentionally source-only so the plugin does not ship another native binary.
"""

import sys
import threading
import time
from typing import Any, Dict, Optional, Set, Tuple


VIRTUAL_KEY_V = 9
RESPONSE_TIMEOUT_SECONDS = 0.2
ALLOW_NEXT_TTL_SECONDS = 2.0

Quartz: Any = None
condition = threading.Condition()
stdout_lock = threading.Lock()
responses: Dict[int, str] = {}
pending_ids: Set[int] = set()
allow_next = False
allow_next_deadline = 0.0
v_pressed = False
request_id = 0
stdin_closed = False
event_tap: Any = None
run_loop: Any = None


def emit(message: str) -> None:
    with stdout_lock:
        sys.stdout.write(f"{message}\n")
        sys.stdout.flush()


def purge_stale_responses_locked() -> None:
    stale_ids = [rid for rid in responses if rid not in pending_ids]
    for rid in stale_ids:
        responses.pop(rid, None)


def process_stdin_line(raw_line: str) -> Optional[str]:
    global allow_next, allow_next_deadline
    line = raw_line.strip()
    if line == "allow-next":
        with condition:
            allow_next = True
            allow_next_deadline = time.monotonic() + ALLOW_NEXT_TTL_SECONDS
        return None
    if line == "cancel-allow-next":
        with condition:
            allow_next = False
            allow_next_deadline = 0.0
        return None
    action, separator, raw_id = line.partition(":")
    if separator == "" or action not in ("consume", "pass"):
        return None
    try:
        parsed_id = int(raw_id)
    except ValueError:
        return None
    with condition:
        if parsed_id in pending_ids:
            responses[parsed_id] = action
            condition.notify_all()
            return None
        purge_stale_responses_locked()
    if action == "consume":
        return f"ack:{parsed_id}:expired"
    return None


def wait_for_paste_decision(
    current_id: int, timeout_seconds: float = RESPONSE_TIMEOUT_SECONDS
) -> Tuple[str, bool]:
    with condition:
        condition.wait_for(
            lambda: current_id in responses or stdin_closed,
            timeout=timeout_seconds,
        )
        pending_ids.discard(current_id)
        action = responses.pop(current_id, None)
        purge_stale_responses_locked()
    if action is None:
        return ("pass", True)
    return (action, False)


def stdin_loop() -> None:
    global stdin_closed
    try:
        for raw_line in sys.stdin:
            reply = process_stdin_line(raw_line)
            if reply is not None:
                emit(reply)
    finally:
        with condition:
            stdin_closed = True
            condition.notify_all()
        if run_loop is not None and Quartz is not None:
            try:
                Quartz.CFRunLoopStop(run_loop)
            except Exception:
                pass


def event_callback(_proxy, event_type, event, _refcon):
    global allow_next, allow_next_deadline, request_id, v_pressed
    if event_type in (
        Quartz.kCGEventTapDisabledByTimeout,
        Quartz.kCGEventTapDisabledByUserInput,
    ):
        if event_tap is not None:
            Quartz.CGEventTapEnable(event_tap, True)
        return event

    keycode = Quartz.CGEventGetIntegerValueField(
        event, Quartz.kCGKeyboardEventKeycode
    )
    if keycode != VIRTUAL_KEY_V:
        return event
    if event_type == Quartz.kCGEventKeyUp:
        v_pressed = False
        return event

    flags = Quartz.CGEventGetFlags(event)
    command = bool(flags & Quartz.kCGEventFlagMaskCommand)
    forbidden = bool(
        flags
        & (
            Quartz.kCGEventFlagMaskShift
            | Quartz.kCGEventFlagMaskAlternate
            | Quartz.kCGEventFlagMaskControl
        )
    )
    if not command or forbidden:
        return event

    with condition:
        if allow_next:
            still_valid = time.monotonic() <= allow_next_deadline
            allow_next = False
            allow_next_deadline = 0.0
            if still_valid:
                return event
        if v_pressed:
            return None
        v_pressed = True
        request_id += 1
        current_id = request_id
        pending_ids.add(current_id)
        deadline_ms = int((time.time() + RESPONSE_TIMEOUT_SECONDS) * 1000)

    emit(f"paste:{current_id}:{deadline_ms}")
    action, timed_out = wait_for_paste_decision(current_id, RESPONSE_TIMEOUT_SECONDS)
    if timed_out:
        emit(f"timeout:{current_id}")
        return event
    if action == "consume":
        emit(f"ack:{current_id}:consumed")
        return None
    emit(f"ack:{current_id}:passed")
    return event


def main() -> int:
    global Quartz, event_tap, run_loop
    try:
        import Quartz as quartz_module
    except Exception:
        emit("quartz-missing")
        return 3
    Quartz = quartz_module

    run_loop = Quartz.CFRunLoopGetCurrent()
    thread = threading.Thread(target=stdin_loop, daemon=True)
    thread.start()
    event_mask = Quartz.CGEventMaskBit(Quartz.kCGEventKeyDown) | Quartz.CGEventMaskBit(
        Quartz.kCGEventKeyUp
    )
    event_tap = Quartz.CGEventTapCreate(
        Quartz.kCGSessionEventTap,
        Quartz.kCGHeadInsertEventTap,
        Quartz.kCGEventTapOptionDefault,
        event_mask,
        event_callback,
        None,
    )
    if event_tap is None:
        emit("accessibility-required")
        return 2
    source = Quartz.CFMachPortCreateRunLoopSource(None, event_tap, 0)
    Quartz.CFRunLoopAddSource(run_loop, source, Quartz.kCFRunLoopCommonModes)
    Quartz.CGEventTapEnable(event_tap, True)
    emit("ready")
    with condition:
        should_run = not stdin_closed
    if should_run:
        Quartz.CFRunLoopRun()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
