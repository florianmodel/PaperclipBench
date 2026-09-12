#!/usr/bin/env python3
"""Run one operator-approved command with a deadline; stop its whole process group."""
import os
import signal
import subprocess
import sys


def main():
    if len(sys.argv) < 3:
        print("usage: with-timeout.py SECONDS COMMAND [ARG ...]", file=sys.stderr)
        return 2
    try:
        seconds = int(sys.argv[1])
        if seconds < 1:
            raise ValueError()
    except ValueError:
        print("SECONDS must be a positive integer", file=sys.stderr)
        return 2
    child = subprocess.Popen(sys.argv[2:], start_new_session=True)

    def interrupted(_signum, _frame):
        raise KeyboardInterrupt()

    signal.signal(signal.SIGTERM, interrupted)

    def stop_group():
        # The launcher may have exited while descendants are still alive.
        # Signal the process group, rather than just pnpm's wrapper process.
        for sig in (signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(child.pid, sig)
            except ProcessLookupError:
                break
            if sig == signal.SIGTERM:
                try:
                    child.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    pass
        child.wait()

    try:
        return child.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        print(f"Deadline exceeded ({seconds}s); stopping command and descendants", file=sys.stderr)
        stop_group()
        return 124
    except KeyboardInterrupt:
        stop_group()
        return 130


if __name__ == "__main__":
    sys.exit(main())
