// Renders the deploy-all build description (`currentBuild.description`) and the console
// messages for a failed deploy. Load it with `load '.cd/scripts/build-description.groovy'`.
//
// Jenkins' Safe-HTML formatter strips <style> blocks and class attributes, so all styling is
// inline.

// The full description once the deploy is done. It leaves out anything already stated in the
// environment's protocol-init overlay, such as the stablecoin mint.
//
// `args.addrs` is the output of `protocol-init read-addresses`, keyed like the
// protocol-deploy-addresses ConfigMap.
def fullDeploy(Map args) {
    return """${metaLine(args.meta)}
<table>
${programIdRows()}
${sectionRow('Vault')}
${plainRow('Vault ID', args.addrs.get('vault-id'))}
${solanaExplorerRow('Vault PDA', args.addrs.get('vault'))}
${solanaExplorerRow('vToken Mint', args.addrs.get('vtoken-mint'))}
${solanaExplorerRow('Fee Recipient', args.addrs.get('fee-recipient'))}
${solanaExplorerRow('Offramp Destination', args.addrs.get('offramp-destination'))}
${sectionRow('Oracles')}
${solanaExplorerRow('vToken Wrapper', args.addrs.get('vtoken-oracle-config'))}
${solanaExplorerRow('Stablecoin Wrapper', args.addrs.get('stablecoin-oracle-config'))}
${sectionRow('Principals')}
${solanaExplorerRow('Protocol Payer', args.addrs.get('payer'))}
${solanaExplorerRow('RBAC Admin', args.addrs.get('rbac-admin'))}
${solanaExplorerRow('vToken Whitelist Signer', args.addrs.get('vtoken-whitelist-signer'))}
${solanaExplorerRow('Compliance Authority', args.addrs.get('compliance-authority'))}
${solanaExplorerRow('vToken Wrapper Admin', args.addrs.get('vtoken-wrapper-admin'))}
${solanaExplorerRow('Stablecoin Wrapper Admin', args.addrs.get('stablecoin-wrapper-admin'))}
${nonceAuthorityRow(args.addrs)}${args.extraRows ?: ''}</table>
<i>${args.footer}</i>"""
}

def awaitingFunding(Map args) {
    return deployAuthorityTable(args, 'Waiting for funding',
        'This build is paused until the ephemeral deploy authority holds the amount above. ' +
        'Whatever is left over is swept to the sweep destination below when the build finishes.')
}

def funded(Map args) {
    return deployAuthorityTable(args, 'Deploy authority funded', 'Deploying programs...')
}

def deployAuthorityTable(Map args, String title, String note) {
    return """${metaLine(args.meta)}
<table>
${sectionRow(title)}
${solanaExplorerRow('Deploy Authority', args.address)}
${plainRow('Amount', "${args.sol} SOL")}
${solanaExplorerRow('Sweep Destination', args.sweepDestination)}
</table>
<i>${note}</i>"""
}

def programIds(String meta) {
    return """${metaLine(meta)}
<table>
${programIdRows()}
</table>"""
}

def deploySection(Map d) {
    return """${sectionRow('Deploy')}
${plainRow('Environment', d.environment)}
${plainRow('Image Tag', d.imageTag)}
"""
}

// Empty when no instruction is custodied, as the deploy then creates no durable nonces.
def nonceAuthorityRow(Map addrs) {
    def authority = addrs.get('nonce-authority')
    return authority ? "${solanaExplorerRow('Nonce Authority', authority)}\n" : ''
}

def programIdRows() {
    return """${sectionRow('Program IDs')}
${solanaExplorerRow('Vault', env.VAULT_PROGRAM_ID)}
${solanaExplorerRow('RBAC', env.RBAC_PROGRAM_ID)}
${solanaExplorerRow('Oracle Wrapper', env.ORACLE_WRAPPER_PROGRAM_ID)}"""
}

def metaLine(String inner) {
    return "<small style=\"color: #8b939d\">${inner}</small>"
}

// A section heading as a row of the one table, so every section shares the label-column
// width. The text is uppercased here because the formatter may drop `text-transform`.
def sectionRow(title) {
    def style = "padding-top: 16px; color: #6b7683; font-size: 11.5px; font-weight: 700; letter-spacing: 0.08em"
    return "<tr><td colspan=\"2\" style=\"${style}\">${title.toUpperCase()}</td></tr>"
}

def solanaExplorerRow(label, addr) {
    return row(label, solanaExplorerLink(addr))
}

def plainRow(label, value) {
    return row(label, "<code>${value}</code>")
}

def row(label, cell) {
    return "<tr><td style=\"vertical-align: top; padding-right: 24px\"><b>${label}</b></td><td>${cell}</td></tr>"
}

def solanaExplorerLink(addr) {
    def cluster = env.SOLANA_CLUSTER
    if (!cluster?.trim()) {
        error('SOLANA_CLUSTER is not set, so an explorer link cannot say which chain it is for')
    }
    def query = cluster == 'mainnet' ? '' : "?cluster=${cluster}"
    return "<code><a href=\"https://explorer.solana.com/address/${addr}${query}\">${addr}</a></code>"
}

// ─── A deploy that failed with programs already on chain ──────────────────────
//
// deploy-all's failure handler runs tools/close-programs to close what the deploy put on chain
// and sweep the deploy authority. Its log says what closed and what is left, so all these add is
// the verdict and, when something is left, the command to retry.

// Programs that are already closed are skipped, so the retry can name every one of them.
def reclaimRetry(String recipient, List ids) {
    def command = ['cargo run -q -p close-programs --',
                   '--keypair <downloaded>/deploy-authority.json',
                   "--recipient ${recipient}",
                   '--sweep'] + ids
    return """
  SOL is left behind. To reclaim it, download archive-keys/deploy-authority.json and run this
  from a checkout of this build's commit, funding the key first if it is empty:

      ${command.join(' \\\n          ')}
"""
}

def reclaimDescription(boolean reclaimed) {
    if (reclaimed) {
        return """<b>DEPLOY FAILED</b><br>
<small>What it had put on chain was closed and its deploy authority emptied.</small>"""
    }
    return """<b>DEPLOY FAILED &mdash; SOL LEFT BEHIND</b><br>
<small>Only the archived <code>deploy-authority.json</code> can reach it. The console log says
how to reclaim it.</small>"""
}

// `load` returns the script's last value, so this hands callers the object with the methods.
return this
