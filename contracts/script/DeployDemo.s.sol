// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Hashes} from "@openzeppelin/contracts/utils/cryptography/Hashes.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";
import {TokenVesting} from "../src/TokenVesting.sol";
import {StakingRewards} from "../src/StakingRewards.sol";
import {Timelock} from "../src/Timelock.sol";
import {MerkleAirdrop} from "../src/MerkleAirdrop.sol";

/// @title DeployDemo
/// @notice Deploys the whole suite with mock tokens and runs a few actions so an indexer has events
///         to pick up. LOCAL ANVIL ONLY: the script refuses to run on any chain other than 31337.
/// @dev Usage (anvil running on :8545, default dev key 0):
///      forge script script/DeployDemo.s.sol --rpc-url http://127.0.0.1:8545 --broadcast \
///        --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
contract DeployDemo is Script {
    error NotLocalAnvil(uint256 chainId);

    /// @notice Addresses produced by `run`, returned so tests and tooling need no log parsing.
    struct Deployment {
        address stakeToken;
        address rewardToken;
        address vesting;
        address staking;
        address airdrop;
        address timelock;
    }

    uint256 internal constant REWARD_DURATION = 7 days;

    function run() external returns (Deployment memory d) {
        if (block.chainid != 31337) revert NotLocalAnvil(block.chainid);

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();

        MockERC20 stakeToken = new MockERC20("Demo Stake", "dSTK", 18);
        MockERC20 rewardToken = new MockERC20("Demo Reward", "dRWD", 18);
        stakeToken.mint(deployer, 1_000_000 ether);
        rewardToken.mint(deployer, 1_000_000 ether);

        // Vesting: two schedules for two demo beneficiaries.
        TokenVesting vesting = new TokenVesting(IERC20(address(rewardToken)), deployer);
        rewardToken.approve(address(vesting), 150_000 ether);
        uint64 now64 = uint64(block.timestamp);
        vesting.createVesting(address(0xA11CE), 100_000 ether, now64, 30 days, 365 days, true);
        vesting.createVesting(address(0xB0B), 50_000 ether, now64, 0, 180 days, false);

        // Staking: fund one reward period and stake from the deployer.
        StakingRewards staking =
            new StakingRewards(IERC20(address(stakeToken)), IERC20(address(rewardToken)), REWARD_DURATION, deployer);
        rewardToken.approve(address(staking), 70_000 ether);
        staking.notifyRewardAmount(70_000 ether);
        stakeToken.approve(address(staking), 10_000 ether);
        staking.stake(10_000 ether);

        // Airdrop: a two-leaf tree (deployer, 0xA11CE), deadline in 30 days; deployer claims its leaf.
        bytes32 leaf0 = keccak256(bytes.concat(keccak256(abi.encode(uint256(0), deployer, uint256(1_000 ether)))));
        bytes32 leaf1 =
            keccak256(bytes.concat(keccak256(abi.encode(uint256(1), address(0xA11CE), uint256(2_000 ether)))));
        bytes32 root = Hashes.commutativeKeccak256(leaf0, leaf1);
        MerkleAirdrop airdrop =
            new MerkleAirdrop(IERC20(address(rewardToken)), root, block.timestamp + 30 days, deployer);
        rewardToken.transfer(address(airdrop), 3_000 ether);
        bytes32[] memory proof = new bytes32[](1);
        proof[0] = leaf1;
        airdrop.claim(0, deployer, 1_000 ether, proof);

        // Timelock: deployer proposes, anyone executes. Hand it the staking contract (Ownable2Step):
        // the transfer is started here and the timelock's `acceptOwnership` call is scheduled; anyone
        // can execute it once the one-minute delay has passed.
        address[] memory proposers = new address[](1);
        proposers[0] = deployer;
        Timelock timelock = new Timelock(1 minutes, proposers, new address[](0));
        staking.transferOwnership(address(timelock));
        timelock.schedule(
            address(staking), 0, abi.encodeWithSignature("acceptOwnership()"), bytes32(0), bytes32(0), 1 minutes
        );

        vm.stopBroadcast();

        console2.log("stakeToken   ", address(stakeToken));
        console2.log("rewardToken  ", address(rewardToken));
        console2.log("vesting      ", address(vesting));
        console2.log("staking      ", address(staking));
        console2.log("airdrop      ", address(airdrop));
        console2.log("timelock     ", address(timelock));
        console2.log("airdropRoot  ");
        console2.logBytes32(root);

        d = Deployment(
            address(stakeToken),
            address(rewardToken),
            address(vesting),
            address(staking),
            address(airdrop),
            address(timelock)
        );
    }
}
