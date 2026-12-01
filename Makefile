.PHONY: help setup new-program test test-skip localnet airdrop keys

help:
	@echo "Targets:"
	@echo "  make setup          # install keys and program id"
	@echo "  make new-program     # interactive program scaffolding"
	@echo "  make test            # run tests (APP_DIR optional)"
	@echo "  make test-skip        # run tests with --skip-local-validator"
	@echo "  make localnet         # start local validator"
	@echo "  make airdrop ROLE N   # airdrop to role (default 2)"
	@echo "  make keys             # generate local keypairs"
	@echo "  make program-id       # generate program id for workspace"

setup:
	scripts/setup.sh

new-program:
	scripts/new-program.sh

test:
	scripts/test.sh

test-skip:
	scripts/test.sh --skip-local-validator

airdrop:
	@if [ -z "$(ROLE)" ]; then \
		echo "Usage: make airdrop ROLE=payer N=2"; \
		exit 1; \
	fi
	@amount=$(N); \
	if [ -z "$$amount" ]; then amount=2; fi; \
	scripts/airdrop.sh $(ROLE) $$amount

keys:
	scripts/keys.sh

