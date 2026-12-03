import { parseAbi } from 'viem'

// Event signatures from docs.ponsfamily.com/v2 (2026-10-31). Other events (CurveCompleted, PoolGraduated, ...)
// have no complete signature in the docs yet, so they are not indexed (see BLOCKERS #7).
export const factoryAbi = parseAbi([
  'event TokenLaunched(address indexed token, address indexed curve, address indexed deployer, address pairToken, uint256 launchConfigId, uint256 graduationThreshold)',
])

// CurveCompleted was recovered from the chain (2026-10-31), not from the Pons docs: the topic0 hash matches
// CurveCompleted(address,uint256,uint256) and real events appear exactly when a curve reaches graduationThreshold
// (second word = quote reserve >= threshold). The parameter names are our own.
export const curveAbi = parseAbi([
  'event CurveCompleted(address token, uint256 quoteReserve, uint256 tokenReserve)',
  'event CurveBuy(address indexed buyer, address indexed recipient, uint256 quoteIn, uint256 tokensOut, uint256 fee, uint256 tax)',
  'event CurveSell(address indexed seller, address indexed recipient, uint256 tokensIn, uint256 quoteOut, uint256 fee, uint256 tax)',
  'function creatorTaxBps() view returns (uint256)',
])

export const erc20Abi = parseAbi([
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
])

export const transferAbi = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)'])

/** Burned event of the burn contract provided by PM. The signature is PENDING until the contract address and ABI are given; adjust it then. */
export const burnedAbi = parseAbi(['event Burned(address indexed caller, uint256 pairSpent, uint256 elysBurned)'])

/** Uniswap v4 PoolManager event; topic0 0xdd466e67... matches the logs on Elysium. */
export const poolManagerAbi = parseAbi([
  'event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)',
])
