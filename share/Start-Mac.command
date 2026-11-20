#!/bin/zsh
cd -- "${0:A:h}"
if ! command -v python3.12 >/dev/null 2>&1; then
  export PATH="/Library/Frameworks/Python.framework/Versions/3.12/bin:$PATH"
fi
if command -v python3.12 >/dev/null 2>&1; then
  python3.12 start.py && exit 0
else
  echo "Install Python 3.12 from https://www.python.org/downloads/"
fi
read 'reply?Press Return to close...'
exit 1
