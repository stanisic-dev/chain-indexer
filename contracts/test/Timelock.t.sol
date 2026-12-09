// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {Timelock} from "../src/Timelock.sol";
import {StakingRewards} from "../src/StakingRewards.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract TimelockTest is Test {
    Timelock internal timelock;
    address internal proposer = makeAddr("proposer");
    address internal executor = makeAddr("executor");
    address internal stranger = makeAddr("stranger");
    uint256 internal constant DELAY = 2 days;

    function _one(address a) internal pure returns (address[] memory arr) {
        arr = new address[](1);
        arr[0] = a;
    }

    function setUp() public {
        timelock = new Timelock(DELAY, _one(proposer), _one(executor));
    }

    function test_ConstructorRoles() public view {
        assertEq(timelock.getMinDelay(), DELAY);
        assertTrue(timelock.hasRole(timelock.PROPOSER_ROLE(), proposer));
        assertTrue(timelock.hasRole(timelock.CANCELLER_ROLE(), proposer));
        assertTrue(timelock.hasRole(timelock.EXECUTOR_ROLE(), executor));
        assertFalse(timelock.hasRole(timelock.EXECUTOR_ROLE(), address(0)));
        // Self-administered: no external admin.
        assertTrue(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(timelock)));
        assertFalse(timelock.hasRole(timelock.DEFAULT_ADMIN_ROLE(), address(this)));
    }

    function test_EmptyExecutorsMeansOpenExecution() public {
        Timelock open = new Timelock(DELAY, _one(proposer), new address[](0));
        assertTrue(open.hasRole(open.EXECUTOR_ROLE(), address(0)));
    }

    function test_RevertWhen_ConstructorBadArgs() public {
        vm.expectRevert(abi.encodeWithSelector(Timelock.DelayTooShort.selector, 59, 60));
        new Timelock(59, _one(proposer), _one(executor));
    }

    function test_RevertWhen_NoProposers() public {
        vm.expectRevert(Timelock.NoProposers.selector);
        new Timelock(DELAY, new address[](0), _one(executor));
    }

    function test_RevertWhen_ZeroProposer() public {
        vm.expectRevert(Timelock.ZeroProposer.selector);
        new Timelock(DELAY, _one(address(0)), _one(executor));
    }

    function test_PreviewSchedule() public view {
        bytes memory data = abi.encodeCall(TimelockController.updateDelay, (3 days));
        (bytes32 id, uint256 readyAt) = timelock.previewSchedule(address(timelock), 0, data, bytes32(0), bytes32("s"));
        assertEq(id, timelock.hashOperation(address(timelock), 0, data, bytes32(0), bytes32("s")));
        assertEq(readyAt, block.timestamp + DELAY);
    }

    /// End-to-end: the timelock owns a StakingRewards and funds a reward period after the delay.
    function test_OwnsStakingAndFundsRewardsAfterDelay() public {
        MockERC20 stk = new MockERC20("Stake", "STK", 18);
        MockERC20 rwd = new MockERC20("Reward", "RWD", 18);
        StakingRewards staking =
            new StakingRewards(IERC20(address(stk)), IERC20(address(rwd)), 7 days, address(timelock));
        rwd.mint(address(timelock), 700 ether);

        address[] memory targets = new address[](2);
        uint256[] memory values = new uint256[](2);
        bytes[] memory payloads = new bytes[](2);
        targets[0] = address(rwd);
        payloads[0] = abi.encodeCall(IERC20.approve, (address(staking), 700 ether));
        targets[1] = address(staking);
        payloads[1] = abi.encodeCall(StakingRewards.notifyRewardAmount, (700 ether));
        bytes32 salt = keccak256("fund-1");

        vm.prank(proposer);
        timelock.scheduleBatch(targets, values, payloads, bytes32(0), salt, DELAY);
        bytes32 id = timelock.hashOperationBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(timelock.isOperationPending(id));

        vm.prank(executor);
        vm.expectRevert();
        timelock.executeBatch(targets, values, payloads, bytes32(0), salt);

        vm.warp(block.timestamp + DELAY);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, timelock.EXECUTOR_ROLE()
            )
        );
        vm.prank(stranger);
        timelock.executeBatch(targets, values, payloads, bytes32(0), salt);

        vm.prank(executor);
        timelock.executeBatch(targets, values, payloads, bytes32(0), salt);
        assertTrue(timelock.isOperationDone(id));
        assertEq(rwd.balanceOf(address(staking)), 700 ether);
        assertEq(staking.rewardRate(), uint256(700 ether) / 7 days);
    }

    function test_RevertWhen_StrangerSchedules() public {
        bytes32 role = timelock.PROPOSER_ROLE();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, role)
        );
        vm.prank(stranger);
        timelock.schedule(address(timelock), 0, "", bytes32(0), bytes32(0), DELAY);
    }

    function test_ProposerCanCancel() public {
        vm.startPrank(proposer);
        timelock.schedule(address(0xdead), 0, "", bytes32(0), bytes32("x"), DELAY);
        bytes32 id = timelock.hashOperation(address(0xdead), 0, "", bytes32(0), bytes32("x"));
        timelock.cancel(id);
        vm.stopPrank();
        assertFalse(timelock.isOperation(id));
    }
}
