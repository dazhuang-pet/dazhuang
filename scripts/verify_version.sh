#!/usr/bin/env bash
set -euo pipefail

ref_name="${1:-${GITHUB_REF_NAME:-}}"
if [ -z "$ref_name" ]; then
  echo "Usage: verify_version.sh <tag>"
  exit 1
fi

tag="${ref_name#v}"
tag="${tag#V}"
core="${tag%-dev}"
core="${core%-Dev}"

display="$core"
case "$tag" in
  *-dev|*-Dev) display="$core-Dev" ;;
  *-Dev.*) display="$tag" ;;
esac

case "$tag" in
  *-Dev.*)
    hyphen="$(echo "$tag" | sed 's/Dev\.0*\([0-9][0-9]*\)/Dev.\1/')"
    ;;
  *-alpha*|*-beta*|*-rc*|*-pre*)
    hyphen="$tag"
    ;;
  *)
    dots="${core//[^.]/}"
    if [ "${#dots}" -ge 3 ]; then
      hyphen="$(echo "$core" | sed 's/\.\([0-9]*\)$/-\1/')"
    else
      hyphen="$core"
    fi
    ;;
esac

fail=0
grep -q "^version = \"$hyphen\"" src-tauri/Cargo.toml || { echo "Cargo.toml != $hyphen"; fail=1; }
grep -q "\"version\": \"$hyphen\"" src-tauri/tauri.conf.json || { echo "tauri.conf.json != $hyphen"; fail=1; }
grep -q "version: '$display'" src/js/character.js || { echo "character.js != $display"; fail=1; }
grep -q "\"version\": \"$display\"" src/assets/character.json || { echo "src/assets/character.json != $display"; fail=1; }
grep -q "\"version\": \"$hyphen\"" package.json || { echo "package.json != $hyphen"; fail=1; }

if [ "${SKIP_ANDROID_MIRROR:-}" != "1" ]; then
  grep -q "VERSION = \"$display\"" android/app/src/main/java/com/dazhuang/pet/PetBridge.kt || { echo "PetBridge.kt != $display"; fail=1; }
  grep -q "versionName = \"$display\"" android/app/build.gradle.kts || { echo "Android versionName != $display"; fail=1; }

  code="$(sed -n 's/.*versionCode = \([0-9][0-9]*\).*/\1/p' android/app/build.gradle.kts | head -1)"
  if [ -z "$code" ]; then
    echo "Android versionCode missing"
    fail=1
  fi
  prev="$(git tag --sort=-creatordate | grep -vx "$ref_name" | head -1 || true)"
  if [ -n "$prev" ] && [ -n "$code" ]; then
    prev_code="$(git show "$prev:android/app/build.gradle.kts" 2>/dev/null | sed -n 's/.*versionCode = \([0-9][0-9]*\).*/\1/p' | head -1 || true)"
    if [ -n "$prev_code" ] && [ "$code" -le "$prev_code" ]; then
      echo "Android versionCode $code <= $prev ($prev_code)"
      fail=1
    fi
  fi

  if ! diff -rq src android/app/src/main/assets/pet >/dev/null 2>&1; then
    echo "Asset drift detected between src/ and android/app/src/main/assets/pet/"
    diff -rq src android/app/src/main/assets/pet || true
    fail=1
  fi
fi

exit "$fail"
