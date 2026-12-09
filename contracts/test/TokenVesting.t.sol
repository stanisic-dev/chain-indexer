// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TokenVesting} from "../src/TokenVesting.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract TokenVestingTest is Test {
    MockERC20 internal token;
    TokenVesting internal vesting;

    address internal owner = makeAddr("owner");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    uint64 internal constant START = 1_000_000;
    uint64 internal constant CLIFF = 30 days;
    uint64 internal constant DURATION = 365 days;
    uint256 internal constant AMOUNT = 365_000 ether;

    event VestingCreated(
        uint256 indexed scheduleId,
        address indexed beneficiary,
        uint256 amount,
        uint64 start,
        uint64 cliff,
        uint64 duration,
        bool revocable
    );
    event TokensReleased(uint256 indexed scheduleId, address indexed beneficiary, uint256 amount);
    event VestingRevoked(uint256 indexed scheduleId, uint256 vestedAmount, uint256 unvestedReturned);

    function setUp() public {
        vm.warp(START);
        token = new MockERC20("Vest", "VST", 18);
        vesting = new TokenVesting(IERC20(address(token)), owner);
        token.mint(owner, 10_000_000 ether);
        vm.prank(owner);
        token.approve(address(vesting), type(uint256).max);
    }

    function _create(address who, uint256 amount, bool revocable) internal returns (uint256) {
        vm.prank(owner);
        return vesting.createVesting(who, amount, START, CLIFF, DURATION, revocable);
    }

    // ------------------------------------------------------------ constructor

    function test_Constructor() public view {
        assertEq(address(vesting.token()), address(token));
        assertEq(vesting.owner(), owner);
        assertEq(vesting.scheduleCount(), 0);
    }

    function test_RevertWhen_ConstructorZeroToken() public {
        vm.expectRevert(TokenVesting.ZeroAddress.selector);
        new TokenVesting(IERC20(address(0)), owner);
    }

    // ----------------------------------------------------------------- create

    function test_CreateVesting() public {
        vm.expectEmit(address(vesting));
        emit VestingCreated(0, alice, AMOUNT, START, START + CLIFF, DURATION, true);
        uint256 id = _create(alice, AMOUNT, true);

        assertEq(id, 0);
        assertEq(vesting.scheduleCount(), 1);
        assertEq(vesting.totalOutstanding(), AMOUNT);
        assertEq(token.balanceOf(address(vesting)), AMOUNT);

        TokenVesting.Schedule memory s = vesting.getSchedule(id);
        assertEq(s.beneficiary, alice);
        assertEq(s.start, START);
        assertEq(s.cliff, START + CLIFF);
        assertEq(s.duration, DURATION);
        assertTrue(s.revocable);
        assertFalse(s.revoked);
        assertEq(s.total, AMOUNT);
        assertEq(s.released, 0);
    }

    function test_CreateMultipleSchedulesForSameBeneficiary() public {
        assertEq(_create(alice, AMOUNT, false), 0);
        assertEq(_create(alice, 1 ether, true), 1);
        assertEq(vesting.totalOutstanding(), AMOUNT + 1 ether);
    }

    function test_RevertWhen_CreateNotOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        vesting.createVesting(alice, AMOUNT, START, CLIFF, DURATION, true);
    }

    function test_RevertWhen_CreateInvalidArgs() public {
        vm.startPrank(owner);
        vm.expectRevert(TokenVesting.ZeroAddress.selector);
        vesting.createVesting(address(0), AMOUNT, START, CLIFF, DURATION, true);
        vm.expectRevert(TokenVesting.ZeroAmount.selector);
        vesting.createVesting(alice, 0, START, CLIFF, DURATION, true);
        vm.expectRevert(TokenVesting.ZeroDuration.selector);
        vesting.createVesting(alice, AMOUNT, START, 0, 0, true);
        vm.expectRevert(TokenVesting.CliffLongerThanDuration.selector);
        vesting.createVesting(alice, AMOUNT, START, DURATION + 1, DURATION, true);
        vm.stopPrank();
    }

    function test_RevertWhen_UnknownSchedule() public {
        vm.expectRevert(abi.encodeWithSelector(TokenVesting.UnknownSchedule.selector, 7));
        vesting.getSchedule(7);
        vm.expectRevert(abi.encodeWithSelector(TokenVesting.UnknownSchedule.selector, 0));
        vesting.release(0);
    }

    // ---------------------------------------------------------------- vesting

    function test_NothingBeforeCliff() public {
        uint256 id = _create(alice, AMOUNT, false);
        vm.warp(START + CLIFF - 1);
        assertEq(vesting.releasable(id), 0);
        vm.expectRevert(abi.encodeWithSelector(TokenVesting.NothingToRelease.selector, id));
        vesting.release(id);
    }

    function test_CliffReleasesTimeProportionalAmount() public {
        uint256 id = _create(alice, AMOUNT, false);
        vm.warp(START + CLIFF);
        uint256 expected = (AMOUNT * CLIFF) / DURATION;
        assertEq(vesting.releasable(id), expected);

        vm.expectEmit(address(vesting));
        emit TokensReleased(id, alice, expected);
        assertEq(vesting.release(id), expected);
        assertEq(token.balanceOf(alice), expected);
        assertEq(vesting.releasable(id), 0);
    }

    function test_FullyVestedAfterDuration() public {
        uint256 id = _create(alice, AMOUNT, false);
        vm.warp(START + DURATION + 1 days);
        vm.prank(bob); // anyone can poke; tokens still go to alice
        vesting.release(id);
        assertEq(token.balanceOf(alice), AMOUNT);
        assertEq(token.balanceOf(bob), 0);
        assertEq(vesting.totalOutstanding(), 0);
        assertEq(vesting.vestedAmount(id, uint64(block.timestamp)), AMOUNT);
    }

    function test_ScheduleStartingInFuture() public {
        vm.prank(owner);
        uint256 id = vesting.createVesting(alice, AMOUNT, START + 100 days, 0, DURATION, false);
        assertEq(vesting.vestedAmount(id, START + 50 days), 0);
        assertEq(vesting.vestedAmount(id, START + 100 days), 0);
        assertEq(vesting.vestedAmount(id, START + 100 days + DURATION / 2), AMOUNT / 2);
    }

    // ----------------------------------------------------------------- revoke

    function test_RevokeMidway() public {
        uint256 id = _create(alice, AMOUNT, true);
        vm.warp(START + DURATION / 2);
        uint256 vested = AMOUNT / 2;
        uint256 ownerBefore = token.balanceOf(owner);

        vm.expectEmit(address(vesting));
        emit VestingRevoked(id, vested, AMOUNT - vested);
        vm.prank(owner);
        assertEq(vesting.revoke(id), AMOUNT - vested);

        assertEq(token.balanceOf(owner), ownerBefore + AMOUNT - vested);
        assertEq(vesting.totalOutstanding(), vested);

        // Time keeps running but nothing more vests.
        vm.warp(START + DURATION * 2);
        assertEq(vesting.releasable(id), vested);
        vesting.release(id);
        assertEq(token.balanceOf(alice), vested);
        assertEq(token.balanceOf(address(vesting)), 0);
    }

    function test_RevokeBeforeCliffReturnsEverything() public {
        uint256 id = _create(alice, AMOUNT, true);
        vm.prank(owner);
        assertEq(vesting.revoke(id), AMOUNT);
        assertEq(vesting.releasable(id), 0);
        assertEq(token.balanceOf(address(vesting)), 0);
    }

    function test_RevokeAfterFullVestingReturnsNothing() public {
        uint256 id = _create(alice, AMOUNT, true);
        vm.warp(START + DURATION);
        uint256 ownerBefore = token.balanceOf(owner);
        vm.prank(owner);
        assertEq(vesting.revoke(id), 0);
        assertEq(token.balanceOf(owner), ownerBefore);
        vesting.release(id);
        assertEq(token.balanceOf(alice), AMOUNT);
    }

    function test_RevokeAfterPartialRelease() public {
        uint256 id = _create(alice, AMOUNT, true);
        vm.warp(START + DURATION / 4);
        vesting.release(id);
        vm.warp(START + DURATION / 2);
        vm.prank(owner);
        vesting.revoke(id);
        vesting.release(id);
        assertEq(token.balanceOf(alice), AMOUNT / 2);
        assertEq(vesting.totalOutstanding(), 0);
    }

    function test_RevertWhen_RevokeNotRevocable() public {
        uint256 id = _create(alice, AMOUNT, false);
        vm.expectRevert(abi.encodeWithSelector(TokenVesting.NotRevocable.selector, id));
        vm.prank(owner);
        vesting.revoke(id);
    }

    function test_RevertWhen_RevokeTwice() public {
        uint256 id = _create(alice, AMOUNT, true);
        vm.startPrank(owner);
        vesting.revoke(id);
        vm.expectRevert(abi.encodeWithSelector(TokenVesting.AlreadyRevoked.selector, id));
        vesting.revoke(id);
        vm.stopPrank();
    }

    function test_RevertWhen_RevokeNotOwner() public {
        uint256 id = _create(alice, AMOUNT, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        vesting.revoke(id);
    }

    function test_OwnershipTransferIsTwoStep() public {
        vm.prank(owner);
        vesting.transferOwnership(bob);
        assertEq(vesting.owner(), owner);
        assertEq(vesting.pendingOwner(), bob);
        vm.prank(bob);
        vesting.acceptOwnership();
        assertEq(vesting.owner(), bob);
    }

    // ------------------------------------------------------------------- fuzz

    function testFuzz_VestedIsMonotonicAndBounded(uint256 amount, uint64 cliff, uint64 duration, uint64 t1, uint64 t2)
        public
    {
        amount = bound(amount, 1, 1e30);
        duration = uint64(bound(duration, 1, 10 * 365 days));
        cliff = uint64(bound(cliff, 0, duration));
        t1 = uint64(bound(t1, START, START + 2 * uint256(duration)));
        t2 = uint64(bound(t2, t1, START + 2 * uint256(duration)));

        token.mint(owner, amount);
        vm.prank(owner);
        uint256 id = vesting.createVesting(alice, amount, START, cliff, duration, false);

        uint256 v1 = vesting.vestedAmount(id, t1);
        uint256 v2 = vesting.vestedAmount(id, t2);
        assertLe(v1, v2);
        assertLe(v2, amount);
        if (t1 < START + cliff) assertEq(v1, 0);
        if (t2 >= START + uint256(duration)) assertEq(v2, amount);
    }

    function testFuzz_ReleaseInStepsSumsToTotal(uint256 amount, uint8 steps) public {
        amount = bound(amount, 1, 1e30);
        steps = uint8(bound(steps, 1, 20));
        token.mint(owner, amount);
        vm.prank(owner);
        uint256 id = vesting.createVesting(alice, amount, START, 0, DURATION, false);

        for (uint256 i = 1; i <= steps; ++i) {
            vm.warp(START + (uint256(DURATION) * i) / steps);
            if (vesting.releasable(id) > 0) vesting.release(id);
        }
        assertEq(token.balanceOf(alice), amount);
        assertEq(vesting.totalOutstanding(), 0);
    }

    function testFuzz_RevokeSplitsExactly(uint256 amount, uint64 at) public {
        amount = bound(amount, 1, 1e30);
        at = uint64(bound(at, START, START + 2 * uint256(DURATION)));
        token.mint(owner, amount);
        vm.prank(owner);
        uint256 id = vesting.createVesting(alice, amount, START, CLIFF, DURATION, true);
        uint256 ownerBefore = token.balanceOf(owner);

        vm.warp(at);
        uint256 vested = vesting.vestedAmount(id, at);
        vm.prank(owner);
        uint256 returned = vesting.revoke(id);
        if (vested > 0) vesting.release(id);

        assertEq(returned + vested, amount);
        assertEq(token.balanceOf(alice), vested);
        assertEq(token.balanceOf(owner) - ownerBefore, returned);
        assertEq(token.balanceOf(address(vesting)), 0);
    }
}
