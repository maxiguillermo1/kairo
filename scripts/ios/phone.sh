#!/bin/bash
# Updates Kairo on the iPhone and opens it. One command, from any folder:
#
#   bash ~/Developer/kairo/scripts/ios/phone.sh
#
# The same place and the same shape as Media Vault's scripts/ios/phone.sh. The work is done by
# native/scripts/phone.sh, which says what each step does.
exec bash "$(cd "$(dirname "$0")/../.." && pwd)/native/scripts/phone.sh" "$@"
