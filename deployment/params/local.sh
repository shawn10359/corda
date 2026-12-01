# A developer's own K8s cluster: the smoke test's parameters, with the validator on this
# machine by default. The mode is chosen before the smoke test's defaults are applied,
# because the first `:=` to run is the one that wins.
: "${VALIDATOR_MODE:=host}"
source "$REPO_ROOT/deployment/params/ci.sh"
