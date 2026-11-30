#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo
  echo " Node.js 가 설치되어 있지 않습니다."
  echo " https://nodejs.org 에서 LTS 버전을 설치한 뒤, 이 파일을 다시 더블클릭하세요."
  read -r -p " (엔터를 누르면 닫힙니다)" _
  exit 1
fi
node --disable-warning=ExperimentalWarning start.js
