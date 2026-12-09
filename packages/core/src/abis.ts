import { parseAbiItem, toEventSelector } from "viem";

/** Event ABIs the built-in decoders understand. */
export const ERC20_TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
export const UNIV2_SWAP = parseAbiItem(
  "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)",
);
export const UNIV3_SWAP = parseAbiItem(
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
);

/** Events emitted by the contract suite in `contracts/`. */
export const SUITE_EVENTS = [
  parseAbiItem(
    "event VestingCreated(uint256 indexed scheduleId, address indexed beneficiary, uint256 amount, uint64 start, uint64 cliff, uint64 duration, bool revocable)",
  ),
  parseAbiItem("event TokensReleased(uint256 indexed scheduleId, address indexed beneficiary, uint256 amount)"),
  parseAbiItem("event VestingRevoked(uint256 indexed scheduleId, uint256 vestedAmount, uint256 unvestedReturned)"),
  parseAbiItem("event Staked(address indexed account, uint256 amount)"),
  parseAbiItem("event Withdrawn(address indexed account, uint256 amount)"),
  parseAbiItem("event RewardPaid(address indexed account, uint256 reward)"),
  parseAbiItem("event RewardAdded(uint256 reward, uint256 rewardRate, uint256 periodFinish)"),
  parseAbiItem("event Claimed(uint256 indexed index, address indexed account, uint256 amount)"),
  parseAbiItem("event Swept(address indexed to, uint256 amount)"),
] as const;

export const TOPIC = {
  transfer: toEventSelector(ERC20_TRANSFER),
  v2Swap: toEventSelector(UNIV2_SWAP),
  v3Swap: toEventSelector(UNIV3_SWAP),
} as const;

/** Minimal read ABI used to resolve token and pool metadata with `eth_call`. */
export const META_ABI = [
  parseAbiItem("function token0() view returns (address)"),
  parseAbiItem("function token1() view returns (address)"),
  parseAbiItem("function decimals() view returns (uint8)"),
  parseAbiItem("function symbol() view returns (string)"),
  parseAbiItem("function balanceOf(address) view returns (uint256)"),
] as const;
