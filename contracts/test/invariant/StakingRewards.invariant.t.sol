// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {StakingRewards} from "../../src/StakingRewards.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

/// @notice Drives StakingRewards with random stakes, withdrawals, claims, reward top-ups,
///         owner recoveries and time jumps, and keeps ghost totals for the invariants.
contract StakingHandler is Test {
    StakingRewards public immutable staking;
    MockERC20 public immutable stakeToken;
    MockERC20 public immutable rewardToken;
    address public immutable owner;

    address[] public actors;
    uint256 public ghostFunded;
    uint256 public ghostPaid;
    uint256 public ghostRecovered;
    bool public ghostWithdrawFailed;

    constructor(StakingRewards staking_, MockERC20 stakeToken_, MockERC20 rewardToken_, address owner_) {
        staking = staking_;
        stakeToken = stakeToken_;
        rewardToken = rewardToken_;
        owner = owner_;
        for (uint256 i; i < 5; ++i) {
            address a = makeAddr(string.concat("staker", vm.toString(i)));
            actors.push(a);
            vm.prank(a);
            stakeToken.approve(address(staking), type(uint256).max);
        }
        vm.prank(owner);
        rewardToken.approve(address(staking), type(uint256).max);
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function stake(uint256 seed, uint256 amount) external {
        address a = _actor(seed);
        amount = bound(amount, 1, 1e27);
        stakeToken.mint(a, amount);
        vm.prank(a);
        staking.stake(amount);
    }

    function withdraw(uint256 seed, uint256 amount) external {
        address a = _actor(seed);
        uint256 bal = staking.balanceOf(a);
        if (bal == 0) return;
        amount = bound(amount, 1, bal);
        vm.prank(a);
        try staking.withdraw(amount) {}
        catch {
            ghostWithdrawFailed = true;
        }
    }

    function getReward(uint256 seed) external {
        address a = _actor(seed);
        uint256 before = rewardToken.balanceOf(a);
        vm.prank(a);
        staking.getReward();
        ghostPaid += rewardToken.balanceOf(a) - before;
    }

    function exit(uint256 seed) external {
        address a = _actor(seed);
        if (staking.balanceOf(a) == 0) return;
        uint256 before = rewardToken.balanceOf(a);
        vm.prank(a);
        try staking.exit() {}
        catch {
            ghostWithdrawFailed = true;
        }
        ghostPaid += rewardToken.balanceOf(a) - before;
    }

    function notify(uint256 amount) external {
        amount = bound(amount, staking.rewardsDuration(), 1e25);
        rewardToken.mint(owner, amount);
        vm.prank(owner);
        staking.notifyRewardAmount(amount);
        ghostFunded += amount;
    }

    function recoverUnallocated(uint256 amount) external {
        // Settle the accumulator first so the view below matches what recoverERC20 will see.
        uint256 unallocated = rewardToken.balanceOf(address(staking)) - staking.rewardReserve();
        if (unallocated == 0) return;
        amount = bound(amount, 1, unallocated);
        vm.prank(owner);
        staking.recoverERC20(IERC20(address(rewardToken)), amount);
        ghostRecovered += amount;
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 10 days));
    }
}

contract StakingRewardsInvariantTest is Test {
    StakingRewards internal staking;
    MockERC20 internal stakeToken;
    MockERC20 internal rewardToken;
    StakingHandler internal handler;
    address internal owner = makeAddr("owner");

    function setUp() public {
        vm.warp(1_000_000);
        stakeToken = new MockERC20("Stake", "STK", 18);
        rewardToken = new MockERC20("Reward", "RWD", 18);
        staking = new StakingRewards(IERC20(address(stakeToken)), IERC20(address(rewardToken)), 7 days, owner);
        handler = new StakingHandler(staking, stakeToken, rewardToken, owner);
        targetContract(address(handler));
    }

    /// (a) Conservation: Σ balances == totalSupply == staking token held by the contract.
    function invariant_StakeConservation() public view {
        uint256 sum;
        for (uint256 i; i < handler.actorCount(); ++i) {
            sum += staking.balanceOf(handler.actors(i));
        }
        assertEq(sum, staking.totalSupply());
        assertEq(stakeToken.balanceOf(address(staking)), staking.totalSupply());
    }

    /// (b) Every staker can withdraw their full balance right now (checked on a state snapshot),
    ///     and no withdrawal attempted by the handler ever failed.
    function invariant_EveryoneCanWithdrawEverything() public {
        assertFalse(handler.ghostWithdrawFailed());
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < handler.actorCount(); ++i) {
            address a = handler.actors(i);
            uint256 bal = staking.balanceOf(a);
            if (bal == 0) continue;
            uint256 before = stakeToken.balanceOf(a);
            vm.prank(a);
            staking.withdraw(bal);
            assertEq(stakeToken.balanceOf(a), before + bal);
        }
        assertEq(staking.totalSupply(), 0);
        vm.revertToState(snap);
    }

    /// (c) Rewards paid never exceed rewards funded, and the outstanding obligation is always backed.
    function invariant_RewardsBackedAndBounded() public view {
        assertLe(handler.ghostPaid(), handler.ghostFunded());
        assertLe(staking.rewardReserve(), rewardToken.balanceOf(address(staking)));
        assertEq(
            rewardToken.balanceOf(address(staking)),
            handler.ghostFunded() - handler.ghostPaid() - handler.ghostRecovered()
        );
    }

    /// Σ earned of all stakers never exceeds what the reserve still covers.
    function invariant_EarnedCoveredByReserve() public view {
        uint256 owed;
        for (uint256 i; i < handler.actorCount(); ++i) {
            owed += staking.earned(handler.actors(i));
        }
        assertLe(owed, staking.rewardReserve());
    }
}
