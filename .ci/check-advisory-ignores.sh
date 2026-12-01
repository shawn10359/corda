#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/../scripts/lib/common.sh"

# Fails when an `[advisories] ignore` entry in deny.toml has no "review by YYYY-MM-DD" in its
# reason, or that date has passed. cargo-deny has no expiry of its own and rejects extra keys on an
# ignore, so the date lives in the reason text.

problems="$(yq -p toml -o json '.advisories.ignore // []' "${REPO_ROOT}/deny.toml" \
  | jq -r --arg today "$(date -u +%Y-%m-%d)" '
      .[]
      | if type == "string" then { id: . } else . end
      | (.id // .crate) as $name
      | (.reason // "") as $reason
      | (if ($reason | test("review by [0-9]{4}-[0-9]{2}-[0-9]{2}"))
         then $reason | capture("review by (?<date>[0-9]{4}-[0-9]{2}-[0-9]{2})").date
         else null end) as $date
      | if $date == null then "deny.toml: \($name) has no \"review by YYYY-MM-DD\" in its reason"
        elif $today > $date then "deny.toml: \($name) was due for review on \($date)"
        else empty end')"

if [[ -n "${problems}" ]]; then
  echo "${problems}"
  exit 1
fi
