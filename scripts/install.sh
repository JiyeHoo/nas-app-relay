#!/bin/sh
set -eu
umask 077
command -v node >/dev/null 2>&1 || { echo '需要 Node.js >= 24.9.0' >&2; exit 1; }
node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<24 || (major===24 && minor<9)) { console.error("需要 Node.js >= 24.9.0"); process.exit(1) }'
relay_src=${NAS_RELAY_SRC:-$(CDPATH= cd -P "$(dirname "$0")/.." && pwd -P)}
export NAS_RELAY_ROOT=${NAS_RELAY_ROOT:-/srv/nas-apps}
exec node "$relay_src/scripts/bootstrap.mjs" "$@"
