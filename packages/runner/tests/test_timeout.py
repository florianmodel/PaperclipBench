"""Fixture-only tests: these never launch the game or a model provider."""
import pathlib
import subprocess
import sys
import tempfile
import time
import unittest

WRAPPER = pathlib.Path(__file__).resolve().parents[1] / 'scripts' / 'with-timeout.py'


class TimeoutTests(unittest.TestCase):
    def test_success_and_failure_exit_status(self):
        for status in (0, 7):
            result = subprocess.run([sys.executable, str(WRAPPER), '5', sys.executable,
                                     '-c', f'raise SystemExit({status})'])
            self.assertEqual(result.returncode, status)

    def test_deadline_stops_descendants(self):
        with tempfile.TemporaryDirectory() as directory:
            sentinel = pathlib.Path(directory) / 'orphan.txt'
            descendant = f'import time,pathlib; time.sleep(2); pathlib.Path({str(sentinel)!r}).write_text("orphan")'
            parent = f'import subprocess,sys,time; subprocess.Popen([sys.executable,"-c",{descendant!r}]); time.sleep(30)'
            result = subprocess.run([sys.executable, str(WRAPPER), '1', sys.executable, '-c', parent],
                                    capture_output=True, text=True, timeout=8)
            self.assertEqual(result.returncode, 124)
            time.sleep(2)
            self.assertFalse(sentinel.exists())

    def test_invalid_deadline(self):
        result = subprocess.run([sys.executable, str(WRAPPER), '0', sys.executable, '-c', 'pass'],
                                capture_output=True)
        self.assertEqual(result.returncode, 2)


if __name__ == '__main__':
    unittest.main()
