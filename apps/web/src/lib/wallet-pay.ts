import { encodeFunctionData, getAddress, parseAbi } from 'viem'

export type Eip1193 = { request(a: { method: string; params?: unknown[] }): Promise<unknown> }

/** The part of /pro/plan and /ask/plan needed to pay the stablecoin from a wallet. */
export interface PaymentPlan {
  price: { raw: string }
  recipient: string
  usdgAddress: string
  chainId: number
  chain?: { name: string; rpcUrl: string; explorerUrl: string; nativeSymbol?: string | undefined } | undefined
}

const erc20 = parseAbi(['function transfer(address to, uint256 value) returns (bool)'])
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** MetaMask answers 4902 for a chain that was not added; some versions wrap it (-32603 + data.originalError). */
export function isUnknownChain(err: unknown): boolean {
  const e = err as { code?: number; data?: { originalError?: { code?: number } } } | null
  return e?.code === 4902 || e?.data?.originalError?.code === 4902 || (e?.code === -32603 && /unrecognized chain|not been added/i.test(String((err as Error).message)))
}

/** Message for a recognised wallet error; null otherwise (the caller shows a generic one). */
export function walletMessage(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : ''
  const code = (err as { code?: number } | null)?.code
  if (/insufficient funds|exceeds balance/i.test(msg)) return 'Your wallet does not have enough funds for the payment and its gas on this network.'
  if (msg === 'no-wallet') return 'No browser wallet found. Install a wallet such as MetaMask, then reload.'
  if (msg === 'wrong-account') return 'Your wallet is on a different account than the one you signed in with. Switch accounts, then try again.'
  if (code === 4001 || /rejected|denied/i.test(msg)) return 'The wallet request was closed. Nothing was sent.'
  if (isUnknownChain(err)) return 'Your wallet does not know this network yet. Add it in your wallet, then try again.'
  return null
}

export const PAYMENT_FAILED = 'The payment transaction failed on-chain. Nothing was charged.'

/**
 * Pay `plan.price` of the stablecoin to `plan.recipient` from the browser wallet: connect, switch (or add) the network,
 * send the transfer, then wait up to about 2 minutes. `confirmed: false` = sent but not confirmed yet.
 * `expectFrom` (optional) = the account the wallet must use, e.g. the signed-in one.
 */
export async function sendTokenPayment(plan: PaymentPlan, expectFrom?: string, onSent?: (hash: string) => void): Promise<{ hash: string; confirmed: boolean }> {
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum
  if (!eth) throw new Error('no-wallet')
  const [from] = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
  if (expectFrom && getAddress(from!) !== getAddress(expectFrom)) throw new Error('wrong-account')
  const chainHex = `0x${plan.chainId.toString(16)}`
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainHex }] })
  } catch (err) {
    // Unknown network: ask the wallet to add it (it shows a confirmation), then continue.
    if (!plan.chain || !isUnknownChain(err)) throw err
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [
        {
          chainId: chainHex,
          chainName: plan.chain.name,
          nativeCurrency: { name: plan.chain.nativeSymbol ?? 'ETH', symbol: plan.chain.nativeSymbol ?? 'ETH', decimals: 18 },
          rpcUrls: [plan.chain.rpcUrl],
          blockExplorerUrls: [plan.chain.explorerUrl],
        },
      ],
    })
  }
  const data = encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [getAddress(plan.recipient), BigInt(plan.price.raw)] })
  const hash = (await eth.request({ method: 'eth_sendTransaction', params: [{ from, to: plan.usdgAddress, data }] })) as string
  onSent?.(hash)
  for (let i = 0; i < 60; i++) {
    const receipt = (await eth.request({ method: 'eth_getTransactionReceipt', params: [hash] })) as { status?: string } | null
    if (receipt) {
      if (receipt.status !== '0x1') throw new Error(PAYMENT_FAILED)
      return { hash, confirmed: true }
    }
    await sleep(2000)
  }
  return { hash, confirmed: false }
}
