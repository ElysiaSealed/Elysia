type Eip1193 = { request(a: { method: string; params?: unknown[] }): Promise<unknown> }

/**
 * Revokes the site's wallet permission (wallet_revokePermissions) so Sign out also disconnects MetaMask.
 * Best effort: a wallet that does not support it (or refuses) is left as is, with no error and no change.
 */
export async function revokeWalletAccess(): Promise<boolean> {
  try {
    const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum
    if (!eth) return false
    await eth.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })
    return true
  } catch {
    return false
  }
}
