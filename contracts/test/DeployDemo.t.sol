// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployDemo} from "../script/DeployDemo.s.sol";
import {Timelock} from "../src/Timelock.sol";
import {StakingRewards} from "../src/StakingRewards.sol";

/// @notice Runs the demo script in-process (no anvil needed) and checks the chain-id guard.
contract DeployDemoTest is Test {
    function test_RunsOnLocalChainId() public {
        vm.chainId(31337);
        DeployDemo.Deployment memory d = new DeployDemo().run();
        // The scheduled acceptOwnership can be executed by anyone after the delay.
        Timelock timelock = Timelock(payable(d.timelock));
        StakingRewards staking = StakingRewards(d.staking);
        vm.warp(block.timestamp + 1 minutes);
        timelock.execute(address(staking), 0, abi.encodeWithSignature("acceptOwnership()"), bytes32(0), bytes32(0));
        assertEq(staking.owner(), address(timelock));
        assertEq(staking.totalSupply(), 10_000 ether);
    }

    function test_RevertWhen_NotLocalChain() public {
        vm.chainId(1);
        DeployDemo d = new DeployDemo();
        vm.expectRevert(abi.encodeWithSelector(DeployDemo.NotLocalAnvil.selector, 1));
        d.run();
    }
}
