// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {DemoPool} from "../src/demo/DemoPool.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract DemoPoolTest is Test {
    MockERC20 internal t0;
    MockERC20 internal t1;
    DemoPool internal pool;
    address internal trader = makeAddr("trader");

    event Swap(
        address indexed sender,
        address indexed recipient,
        int256 amount0,
        int256 amount1,
        uint160 sqrtPriceX96,
        uint128 liquidity,
        int24 tick
    );

    function setUp() public {
        t0 = new MockERC20("Demo Token", "DEMO", 18);
        t1 = new MockERC20("Demo Dollar", "dUSD", 6);
        pool = new DemoPool(t0, t1);
        t0.mint(address(this), 1_000_000e18);
        t1.mint(address(this), 2_000_000e6);
        t0.approve(address(pool), type(uint256).max);
        t1.approve(address(pool), type(uint256).max);
        pool.seed(1_000_000e18, 2_000_000e6);
        t0.mint(trader, 10_000e18);
        t1.mint(trader, 10_000e6);
        vm.startPrank(trader);
        t0.approve(address(pool), type(uint256).max);
        t1.approve(address(pool), type(uint256).max);
        vm.stopPrank();
    }

    function test_seedOnlyOnce() public {
        vm.expectRevert(DemoPool.AlreadySeeded.selector);
        pool.seed(1, 1);
    }

    function test_seedRejectsZero() public {
        DemoPool p = new DemoPool(t0, t1);
        vm.expectRevert(DemoPool.ZeroAmount.selector);
        p.seed(0, 1);
    }

    function test_swapZeroForOneEmitsV3Event() public {
        vm.prank(trader);
        vm.expectEmit(true, true, false, false, address(pool));
        emit Swap(trader, trader, 0, 0, 0, 0, 0);
        uint256 out = pool.swap(true, 100e18, trader);
        assertGt(out, 0);
        assertEq(pool.reserve0(), 1_000_100e18);
        assertEq(t1.balanceOf(trader), 10_000e6 + out);
    }

    function test_swapOneForZero() public {
        uint256 before = t0.balanceOf(trader);
        vm.prank(trader);
        uint256 out = pool.swap(false, 1_000e6, trader);
        assertEq(t0.balanceOf(trader), before + out);
        assertEq(pool.reserve1(), 2_001_000e6);
    }

    function test_priceMatchesReserves() public view {
        // token1/token0 in raw units = 2e12 / 1e24 = 2e-12; sqrt · 2^96 ≈ 1.12e23.
        uint256 p = pool.sqrtPriceX96();
        assertApproxEqRel(p * p >> 192, 0, 1); // tiny raw price rounds to 0 after the shift
        assertGt(p, 1e23);
        assertLt(p, 1.2e23);
    }

    function test_swapRejectsZero() public {
        vm.expectRevert(DemoPool.ZeroAmount.selector);
        pool.swap(true, 0, trader);
        vm.prank(trader);
        vm.expectRevert(DemoPool.ZeroAmount.selector);
        pool.swap(true, 1, trader); // 1 wei of DEMO buys less than 1 wei of dUSD
    }

    function testFuzz_constantProductNeverDecreases(bool dir, uint96 amount) public {
        amount = uint96(dir ? bound(amount, 1e15, 10_000e18) : bound(amount, 1e3, 10_000e6));
        uint256 k0 = pool.reserve0() * pool.reserve1();
        vm.prank(trader);
        pool.swap(dir, amount, trader);
        assertGe(pool.reserve0() * pool.reserve1(), k0);
        assertEq(t0.balanceOf(address(pool)), pool.reserve0());
        assertEq(t1.balanceOf(address(pool)), pool.reserve1());
    }
}
