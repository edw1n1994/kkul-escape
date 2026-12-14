# 예약용 크롬 프로필 경로를 정한다. 실행하지 말고 source 해서 쓴다 → PROFILE 이 설정된다.
#
#   . scripts/chrome-profile.sh
#   KE_PROFILE_READONLY=1 . scripts/chrome-profile.sh   # 검사 전용: 폴더를 옮기지 않는다
#
# 기본값은 재부팅 뒤에도 남는 홈 아래 폴더다. 예전 기본값 /tmp/keyescape-chrome-profile 은
# 재부팅·임시 폴더 정리 때 지워져, 로그인과 쿠키가 없는 새 브라우저로 매번 다시 시작했다.
# KEYESCAPE_PROFILE 을 주면 그 값을 그대로 쓴다(컨테이너, 두 번째 크롬 등).
KE_LEGACY_PROFILE=/tmp/keyescape-chrome-profile
PROFILE="${KEYESCAPE_PROFILE:-${HOME:-/tmp}/.kkul-escape/chrome-profile}"

# 예전 폴더가 남아 있으면 한 번만 옮겨 사이트 로그인을 이어 쓴다.
if [ -z "${KEYESCAPE_PROFILE:-}" ] && [ ! -e "$PROFILE" ] && [ -d "$KE_LEGACY_PROFILE" ]; then
  if [ "${KE_PROFILE_READONLY:-0}" = 1 ] || pgrep -f -- "--user-data-dir=$KE_LEGACY_PROFILE" >/dev/null 2>&1; then
    PROFILE="$KE_LEGACY_PROFILE"   # 검사 전용이거나 크롬이 쓰는 중이면 이번에는 그대로 쓴다
  elif ! { mkdir -p "$(dirname "$PROFILE")" && mv "$KE_LEGACY_PROFILE" "$PROFILE"; } 2>/dev/null; then
    PROFILE="$KE_LEGACY_PROFILE"
  fi
fi
