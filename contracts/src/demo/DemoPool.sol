// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @title DemoPool
/// @notice A constant-product pool for the local anvil demo. It is NOT a Uniswap pool and has no fees or LP
///         shares; it exists so the indexer has realistic swaps to read on a dev chain. It emits the exact
///         Uniswap V3 `Swap` event, so the production V3 decoder handles it unchanged.
/// @dev Local demo only. Liquidity is seeded once by `seed`; there is no way to withdraw it.
contract DemoPool {
    using SafeERC20 for IERC20;

    IERC20 public immutable token0;
    IERC20 public immutable token1;
    uint256 public reserve0;
    uint256 public reserve1;

    /// @dev Same signature and topic as Uniswap V3's `Swap`.
    event Swap(
        address indexed sender,
        address indexed recipient,
        int256 amount0,
        int256 amount1,
        uint160 sqrtPriceX96,
        uint128 liquidity,
        int24 tick
    );

    error AlreadySeeded();
    error ZeroAmount();

    constructor(IERC20 token0_, IERC20 token1_) {
        token0 = token0_;
        token1 = token1_;
    }

    /// @notice Pulls the initial reserves from the caller. Callable once.
    function seed(uint256 amount0, uint256 amount1) external {
        if (reserve0 != 0 || reserve1 != 0) revert AlreadySeeded();
        if (amount0 == 0 || amount1 == 0) revert ZeroAmount();
        reserve0 = amount0;
        reserve1 = amount1;
        token0.safeTransferFrom(msg.sender, address(this), amount0);
        token1.safeTransferFrom(msg.sender, address(this), amount1);
    }

    /// @notice Sells `amountIn` of token0 (`zeroForOne`) or token1 for the other, x·y = k, output to `recipient`.
    function swap(bool zeroForOne, uint256 amountIn, address recipient) external returns (uint256 amountOut) {
        if (amountIn == 0) revert ZeroAmount();
        (uint256 rIn, uint256 rOut) = zeroForOne ? (reserve0, reserve1) : (reserve1, reserve0);
        amountOut = (amountIn * rOut) / (rIn + amountIn);
        if (amountOut == 0) revert ZeroAmount();
        (IERC20 tIn, IERC20 tOut) = zeroForOne ? (token0, token1) : (token1, token0);
        if (zeroForOne) {
            reserve0 = rIn + amountIn;
            reserve1 = rOut - amountOut;
        } else {
            reserve1 = rIn + amountIn;
            reserve0 = rOut - amountOut;
        }
        tIn.safeTransferFrom(msg.sender, address(this), amountIn);
        tOut.safeTransfer(recipient, amountOut);
        int256 dIn = int256(amountIn);
        int256 dOut = -int256(amountOut);
        emit Swap(
            msg.sender,
            recipient,
            zeroForOne ? dIn : dOut,
            zeroForOne ? dOut : dIn,
            sqrtPriceX96(),
            uint128(Math.sqrt(reserve0 * reserve1)),
            0
        );
    }

    /// @notice Current price as Uniswap's sqrt(token1/token0) · 2^96.
    function sqrtPriceX96() public view returns (uint160) {
        return uint160(Math.sqrt(Math.mulDiv(reserve1, 1 << 192, reserve0)));
    }
}
