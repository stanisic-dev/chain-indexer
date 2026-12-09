// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {StakingRewards} from "../src/StakingRewards.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";
import {FeeOnTransferToken} from "./mocks/FeeOnTransferToken.sol";

contract StakingRewardsTest is Test {
    MockERC20 internal stakeToken;
    MockERC20 internal rewardToken;
    StakingRewards internal staking;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    uint256 internal constant DURATION = 7 days;
    uint256 internal constant REWARD = 7_000 ether; // 1e18 * 1000 / day

    event Staked(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);
    event RewardPaid(address indexed account, uint256 reward);
    event RewardAdded(uint256 reward, uint256 rewardRate, uint256 periodFinish);
    event RewardsDurationUpdated(uint256 newDuration);
    event Recovered(address indexed token, uint256 amount);

    function setUp() public {
        vm.warp(1_000_000);
        stakeToken = new MockERC20("Stake", "STK", 18);
        rewardToken = new MockERC20("Reward", "RWD", 18);
        staking = new StakingRewards(IERC20(address(stakeToken)), IERC20(address(rewardToken)), DURATION, owner);

        rewardToken.mint(owner, 1_000_000 ether);
        vm.prank(owner);
        rewardToken.approve(address(staking), type(uint256).max);

        for (uint256 i; i < 2; ++i) {
            address who = i == 0 ? alice : bob;
            stakeToken.mint(who, 1_000_000 ether);
            vm.prank(who);
            stakeToken.approve(address(staking), type(uint256).max);
        }
    }

    function _stake(address who, uint256 amount) internal {
        vm.prank(who);
        staking.stake(amount);
    }

    function _notify(uint256 amount) internal {
        vm.prank(owner);
        staking.notifyRewardAmount(amount);
    }

    // ------------------------------------------------------------ constructor

    function test_Constructor() public view {
        assertEq(address(staking.stakingToken()), address(stakeToken));
        assertEq(address(staking.rewardsToken()), address(rewardToken));
        assertEq(staking.rewardsDuration(), DURATION);
        assertEq(staking.owner(), owner);
    }

    function test_RevertWhen_ConstructorZeroStakingToken() public {
        IERC20 r = IERC20(address(rewardToken));
        vm.expectRevert(StakingRewards.ZeroAddress.selector);
        new StakingRewards(IERC20(address(0)), r, DURATION, owner);
    }

    function test_RevertWhen_ConstructorZeroRewardToken() public {
        vm.expectRevert(StakingRewards.ZeroAddress.selector);
        new StakingRewards(IERC20(address(stakeToken)), IERC20(address(0)), DURATION, owner);
    }

    function test_RevertWhen_ConstructorSameToken() public {
        IERC20 s = IERC20(address(stakeToken));
        vm.expectRevert(StakingRewards.SameToken.selector);
        new StakingRewards(s, s, DURATION, owner);
    }

    function test_RevertWhen_ConstructorZeroDuration() public {
        IERC20 s = IERC20(address(stakeToken));
        IERC20 r = IERC20(address(rewardToken));
        vm.expectRevert(StakingRewards.ZeroAmount.selector);
        new StakingRewards(s, r, 0, owner);
    }

    // ------------------------------------------------------------ stake / withdraw

    function test_StakeAndWithdraw() public {
        vm.expectEmit(address(staking));
        emit Staked(alice, 100 ether);
        _stake(alice, 100 ether);
        assertEq(staking.balanceOf(alice), 100 ether);
        assertEq(staking.totalSupply(), 100 ether);
        assertEq(stakeToken.balanceOf(address(staking)), 100 ether);

        vm.expectEmit(address(staking));
        emit Withdrawn(alice, 40 ether);
        vm.prank(alice);
        staking.withdraw(40 ether);
        assertEq(staking.balanceOf(alice), 60 ether);
        assertEq(staking.totalSupply(), 60 ether);
        assertEq(stakeToken.balanceOf(alice), 1_000_000 ether - 60 ether);
    }

    function test_RevertWhen_StakeZero() public {
        vm.expectRevert(StakingRewards.ZeroAmount.selector);
        _stake(alice, 0);
    }

    function test_RevertWhen_WithdrawZeroOrTooMuch() public {
        _stake(alice, 10 ether);
        vm.startPrank(alice);
        vm.expectRevert(StakingRewards.ZeroAmount.selector);
        staking.withdraw(0);
        vm.expectRevert(abi.encodeWithSelector(StakingRewards.InsufficientBalance.selector, 11 ether, 10 ether));
        staking.withdraw(11 ether);
        vm.stopPrank();
    }

    // --------------------------------------------------------------- rewards

    function test_NotifyRewardAmount() public {
        uint256 rate = REWARD / DURATION;
        vm.expectEmit(address(staking));
        emit RewardAdded(REWARD, rate, block.timestamp + DURATION);
        _notify(REWARD);

        assertEq(staking.rewardRate(), rate);
        assertEq(staking.periodFinish(), block.timestamp + DURATION);
        assertEq(staking.lastUpdateTime(), block.timestamp);
        assertEq(staking.rewardReserve(), rate * DURATION);
        assertEq(staking.getRewardForDuration(), rate * DURATION);
        assertEq(rewardToken.balanceOf(address(staking)), REWARD);
    }

    function test_RewardViewsTrackTime() public {
        assertEq(staking.lastTimeRewardApplicable(), 0);
        assertEq(staking.rewardPerToken(), 0); // nothing staked
        _stake(alice, 100 ether);
        _notify(REWARD);
        uint256 rate = staking.rewardRate();

        vm.warp(block.timestamp + 1 days);
        assertEq(staking.lastTimeRewardApplicable(), block.timestamp);
        assertEq(staking.rewardPerToken(), (1 days * rate * 1e18) / 100 ether);

        vm.warp(block.timestamp + 30 days);
        assertEq(staking.lastTimeRewardApplicable(), staking.periodFinish());
        assertEq(staking.rewardPerToken(), (DURATION * rate * 1e18) / 100 ether);
    }

    function test_SingleStakerEarnsWholePeriod() public {
        _stake(alice, 100 ether);
        _notify(REWARD);
        vm.warp(block.timestamp + DURATION + 1 days);

        uint256 expected = staking.rewardRate() * DURATION;
        assertApproxEqAbs(staking.earned(alice), expected, 1e6);

        uint256 earned = staking.earned(alice);
        vm.expectEmit(address(staking));
        emit RewardPaid(alice, earned);
        vm.prank(alice);
        staking.getReward();
        assertEq(rewardToken.balanceOf(alice), earned);
        assertEq(staking.rewards(alice), 0);
        assertLe(staking.rewardReserve(), rewardToken.balanceOf(address(staking)));
    }

    function test_TwoStakersSplitProRata() public {
        _stake(alice, 100 ether);
        _stake(bob, 300 ether);
        _notify(REWARD);
        vm.warp(block.timestamp + DURATION);

        uint256 total = staking.rewardRate() * DURATION;
        assertApproxEqAbs(staking.earned(alice), total / 4, 1e6);
        assertApproxEqAbs(staking.earned(bob), (total * 3) / 4, 1e6);
    }

    function test_LateStakerEarnsOnlyFromJoin() public {
        _stake(alice, 100 ether);
        _notify(REWARD);
        vm.warp(block.timestamp + DURATION / 2);
        _stake(bob, 100 ether);
        vm.warp(block.timestamp + DURATION / 2);

        uint256 total = staking.rewardRate() * DURATION;
        assertApproxEqAbs(staking.earned(alice), (total * 3) / 4, 1e6);
        assertApproxEqAbs(staking.earned(bob), total / 4, 1e6);
    }

    function test_GetRewardWithNothingEarnedIsNoop() public {
        vm.recordLogs();
        vm.prank(alice);
        staking.getReward();
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(rewardToken.balanceOf(alice), 0);
    }

    function test_Exit() public {
        _stake(alice, 100 ether);
        _notify(REWARD);
        vm.warp(block.timestamp + DURATION);
        uint256 earned = staking.earned(alice);

        vm.prank(alice);
        staking.exit();
        assertEq(staking.balanceOf(alice), 0);
        assertEq(stakeToken.balanceOf(alice), 1_000_000 ether);
        assertEq(rewardToken.balanceOf(alice), earned);
    }

    function test_NotifyDuringActivePeriodRollsOverLeftover() public {
        _stake(alice, 100 ether);
        _notify(REWARD);
        vm.warp(block.timestamp + DURATION / 2);

        uint256 leftover = (staking.periodFinish() - block.timestamp) * staking.rewardRate();
        _notify(REWARD);
        assertEq(staking.rewardRate(), (REWARD + leftover) / DURATION);
        assertEq(staking.periodFinish(), block.timestamp + DURATION);

        vm.warp(block.timestamp + DURATION);
        vm.prank(alice);
        staking.getReward();
        // Alice was alone the whole time, so she gets everything except rounding dust.
        assertApproxEqAbs(rewardToken.balanceOf(alice), 2 * REWARD, 1e7);
        assertLe(staking.rewardReserve(), rewardToken.balanceOf(address(staking)));
    }

    function test_EmissionsWithNoStakersAreReleasedFromReserve() public {
        _notify(REWARD);
        vm.warp(block.timestamp + DURATION / 2);
        _stake(alice, 100 ether); // half the period passed with nobody staked
        vm.warp(block.timestamp + DURATION);

        uint256 half = staking.rewardRate() * (DURATION / 2);
        vm.prank(alice);
        staking.getReward();
        assertApproxEqAbs(rewardToken.balanceOf(alice), half, 1e6);

        // The unemitted half is now unallocated and can be recovered by the owner.
        uint256 unallocated = rewardToken.balanceOf(address(staking)) - staking.rewardReserve();
        assertApproxEqAbs(unallocated, REWARD - half, 1e6);
        vm.prank(owner);
        staking.recoverERC20(IERC20(address(rewardToken)), unallocated);
    }

    function test_RevertWhen_NotifyNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        staking.notifyRewardAmount(REWARD);
    }

    function test_RevertWhen_NotifyZeroOrDust() public {
        vm.startPrank(owner);
        vm.expectRevert(StakingRewards.ZeroAmount.selector);
        staking.notifyRewardAmount(0);
        vm.expectRevert(StakingRewards.RewardTooSmall.selector);
        staking.notifyRewardAmount(DURATION - 1);
        vm.stopPrank();
    }

    function test_RevertWhen_NotifyUnfunded() public {
        vm.prank(owner);
        rewardToken.approve(address(staking), 0);
        vm.expectRevert(); // ERC20InsufficientAllowance from the pull
        _notify(REWARD);
    }

    function test_RevertWhen_FeeOnTransferRewardShortDelivers() public {
        FeeOnTransferToken fee = new FeeOnTransferToken();
        StakingRewards s = new StakingRewards(IERC20(address(stakeToken)), IERC20(address(fee)), DURATION, owner);
        fee.mint(owner, REWARD);
        vm.startPrank(owner);
        fee.approve(address(s), REWARD);
        uint256 reserve = (REWARD / DURATION) * DURATION;
        vm.expectRevert(
            abi.encodeWithSelector(StakingRewards.InsufficientRewardBalance.selector, reserve, REWARD - REWARD / 100)
        );
        s.notifyRewardAmount(REWARD);
        vm.stopPrank();
    }

    // -------------------------------------------------------- owner settings

    function test_SetRewardsDuration() public {
        vm.expectEmit(address(staking));
        emit RewardsDurationUpdated(30 days);
        vm.prank(owner);
        staking.setRewardsDuration(30 days);
        assertEq(staking.rewardsDuration(), 30 days);
    }

    function test_RevertWhen_SetRewardsDurationBadCases() public {
        _notify(REWARD);
        vm.startPrank(owner);
        vm.expectRevert(StakingRewards.RewardPeriodActive.selector);
        staking.setRewardsDuration(30 days);
        vm.warp(block.timestamp + DURATION + 1);
        vm.expectRevert(StakingRewards.ZeroAmount.selector);
        staking.setRewardsDuration(0);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        staking.setRewardsDuration(1 days);
    }

    // -------------------------------------------------------------- recovery

    function test_RecoverForeignToken() public {
        MockERC20 stray = new MockERC20("Stray", "STR", 18);
        stray.mint(address(staking), 5 ether);
        vm.expectEmit(address(staking));
        emit Recovered(address(stray), 5 ether);
        vm.prank(owner);
        staking.recoverERC20(IERC20(address(stray)), 5 ether);
        assertEq(stray.balanceOf(owner), 5 ether);
    }

    function test_RevertWhen_RecoverStakingToken() public {
        _stake(alice, 100 ether);
        vm.expectRevert(StakingRewards.CannotRecoverStakingToken.selector);
        vm.prank(owner);
        staking.recoverERC20(IERC20(address(stakeToken)), 1);
    }

    function test_RevertWhen_RecoverAllocatedReward() public {
        _stake(alice, 100 ether);
        _notify(REWARD);
        rewardToken.mint(address(staking), 1 ether); // stray extra reward tokens
        uint256 unallocated = rewardToken.balanceOf(address(staking)) - staking.rewardReserve();

        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(StakingRewards.RecoverExceedsUnallocated.selector, unallocated + 1, unallocated)
        );
        staking.recoverERC20(IERC20(address(rewardToken)), unallocated + 1);

        vm.prank(owner);
        staking.recoverERC20(IERC20(address(rewardToken)), unallocated);

        // Alice still gets the full period.
        vm.warp(block.timestamp + DURATION);
        vm.prank(alice);
        staking.getReward();
        assertApproxEqAbs(rewardToken.balanceOf(alice), staking.rewardRate() * DURATION, 1e6);
    }

    function test_RevertWhen_RecoverNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        staking.recoverERC20(IERC20(address(rewardToken)), 1);
    }

    function test_WithdrawWorksAfterOwnerRenounces() public {
        _stake(alice, 100 ether);
        _notify(REWARD);
        vm.prank(owner);
        staking.renounceOwnership();
        vm.warp(block.timestamp + 3 days);
        vm.prank(alice);
        staking.exit();
        assertEq(stakeToken.balanceOf(alice), 1_000_000 ether);
        assertGt(rewardToken.balanceOf(alice), 0);
    }

    // ------------------------------------------------------------------- fuzz

    function testFuzz_StakeWithdrawRoundTrip(uint256 amount, uint256 out) public {
        amount = bound(amount, 1, 1_000_000 ether);
        out = bound(out, 1, amount);
        _stake(alice, amount);
        vm.prank(alice);
        staking.withdraw(out);
        assertEq(staking.balanceOf(alice), amount - out);
        assertEq(stakeToken.balanceOf(address(staking)), amount - out);
        assertEq(stakeToken.balanceOf(alice), 1_000_000 ether - amount + out);
    }

    function testFuzz_RewardsNeverExceedFunding(uint256 reward, uint256 a, uint256 b, uint256 t1, uint256 t2) public {
        reward = bound(reward, DURATION, 500_000 ether);
        a = bound(a, 1, 1_000_000 ether);
        b = bound(b, 1, 1_000_000 ether);
        t1 = bound(t1, 0, 2 * DURATION);
        t2 = bound(t2, 0, 2 * DURATION);

        _stake(alice, a);
        _notify(reward);
        vm.warp(block.timestamp + t1);
        _stake(bob, b);
        vm.warp(block.timestamp + t2);

        vm.prank(alice);
        staking.exit();
        vm.prank(bob);
        staking.exit();

        uint256 paid = rewardToken.balanceOf(alice) + rewardToken.balanceOf(bob);
        assertLe(paid, reward);
        assertLe(staking.rewardReserve(), rewardToken.balanceOf(address(staking)));
        assertEq(stakeToken.balanceOf(address(staking)), 0);
    }
}
