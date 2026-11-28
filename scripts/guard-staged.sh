#!/usr/bin/env bash
set -euo pipefail

MAX_FILE_BYTES=1048576

fail() {
  echo "guard-staged: ERROR: $1" >&2
  exit 1
}

while IFS= read -r -d '' file; do
  if [[ "$file" =~ (^|/)\.env($|\.) ]] && [[ ! "$file" =~ (^|/)\.env\.example$ ]]; then
    fail "forbidden env file staged: $file"
  fi

  case "$file" in
    *.pem|*.key|*.log|*.sqlite|*.sqlite3)
      fail "forbidden file extension staged: $file"
      ;;
  esac

  if [[ "$file" =~ (^|/)(TASKS\.md|GIT_WORKFLOW\.md|CLAUDE\.local\.md)$ ]]; then
    fail "forbidden local process file staged: $file"
  fi

  if [[ "$file" =~ (^|/)(scratch|node_modules|dist|coverage)/ ]]; then
    fail "forbidden directory staged: $file"
  fi

  size=$(git cat-file -s ":$file")
  if [[ "$file" == packages/analyzer/grammars/*.wasm ]]; then
    if (( size > 2097152 )); then
      fail "vendored wasm grammar exceeds 2 MB ($size bytes): $file"
    fi
  elif (( size > MAX_FILE_BYTES )); then
    fail "staged file exceeds 1 MB ($size bytes): $file"
  fi
done < <(git diff --cached --name-only --diff-filter=ACM -z)
