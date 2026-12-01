# Lists high/critical Node.js core CVEs, from the nodejs/security-wg database (vuln/core/index.json),
# that are fixed in a newer release of the same major line than $cur (e.g. "v22.1.0").
# Usage: jq -r --arg cur v22.1.0 -f .ci/node-vulns.jq index.json
def v: ltrimstr("v") | split(".") | map(tonumber);
($cur | v) as $c
| to_entries[].value
| select(.severity == "high" or .severity == "critical")
| ((.patched // "") | split(" || ")
    | map(select(startswith("^")) | ltrimstr("^") | {s: ., p: (try v catch null)} | select(.p != null))
    | map(select(.p[0] == $c[0]))
    | .[0]) as $fix
| select($fix != null and $c < $fix.p)
| "\(.cve | join(",")) (\(.severity)) fixed in \($fix.s)"
