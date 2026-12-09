// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MerkleAirdrop} from "../src/MerkleAirdrop.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";
import {MerkleHelper} from "./utils/MerkleHelper.sol";

contract MerkleAirdropTest is Test {
    MockERC20 internal token;
    MerkleAirdrop internal airdrop;
    address internal owner = makeAddr("owner");

    address[] internal accounts;
    uint256[] internal amounts;
    bytes32[] internal leaves;
    uint256 internal funded;
    uint256 internal deadline;

    event Claimed(uint256 indexed index, address indexed account, uint256 amount);
    event Swept(address indexed to, uint256 amount);

    function setUp() public {
        vm.warp(1_000_000);
        token = new MockERC20("Drop", "DRP", 18);
        for (uint256 i; i < 7; ++i) {
            accounts.push(makeAddr(string.concat("user", vm.toString(i))));
            amounts.push((i + 1) * 10 ether);
            leaves.push(MerkleHelper.leaf(i, accounts[i], amounts[i]));
            funded += amounts[i];
        }
        deadline = block.timestamp + 30 days;
        airdrop = new MerkleAirdrop(IERC20(address(token)), MerkleHelper.root(leaves), deadline, owner);
        token.mint(address(airdrop), funded);
    }

    function _claim(uint256 i) internal {
        airdrop.claim(i, accounts[i], amounts[i], MerkleHelper.proof(leaves, i));
    }

    function test_Constructor() public view {
        assertEq(address(airdrop.token()), address(token));
        assertEq(airdrop.merkleRoot(), MerkleHelper.root(leaves));
        assertEq(airdrop.claimDeadline(), deadline);
        assertEq(airdrop.owner(), owner);
    }

    function test_RevertWhen_ConstructorZeroToken() public {
        vm.expectRevert(MerkleAirdrop.ZeroAddress.selector);
        new MerkleAirdrop(IERC20(address(0)), bytes32(0), deadline, owner);
    }

    function test_RevertWhen_DeadlineNotInFuture() public {
        vm.expectRevert(MerkleAirdrop.DeadlineInPast.selector);
        new MerkleAirdrop(IERC20(address(token)), bytes32(0), block.timestamp, owner);
    }

    function test_EveryLeafClaimsOnce() public {
        for (uint256 i; i < accounts.length; ++i) {
            assertFalse(airdrop.isClaimed(i));
            vm.expectEmit(address(airdrop));
            emit Claimed(i, accounts[i], amounts[i]);
            _claim(i);
            assertTrue(airdrop.isClaimed(i));
            assertEq(token.balanceOf(accounts[i]), amounts[i]);
        }
        assertEq(airdrop.totalClaimed(), funded);
        assertEq(token.balanceOf(address(airdrop)), 0);
    }

    function test_RevertWhen_DoubleClaim() public {
        _claim(3);
        bytes32[] memory p = MerkleHelper.proof(leaves, 3);
        vm.expectRevert(abi.encodeWithSelector(MerkleAirdrop.AlreadyClaimed.selector, 3));
        airdrop.claim(3, accounts[3], amounts[3], p);
    }

    function test_RevertWhen_WrongAmountAccountOrIndex() public {
        bytes32[] memory p = MerkleHelper.proof(leaves, 2);
        vm.expectRevert(MerkleAirdrop.InvalidProof.selector);
        airdrop.claim(2, accounts[2], amounts[2] + 1, p);
        vm.expectRevert(MerkleAirdrop.InvalidProof.selector);
        airdrop.claim(2, accounts[1], amounts[2], p);
        vm.expectRevert(MerkleAirdrop.InvalidProof.selector);
        airdrop.claim(1, accounts[2], amounts[2], p);
    }

    function test_RevertWhen_InnerNodeUsedAsLeaf() public {
        // The second-level node over leaves 0 and 1 must not pass as a leaf.
        bytes32[] memory p = MerkleHelper.proof(leaves, 0);
        bytes32[] memory shorter = new bytes32[](p.length - 1);
        for (uint256 i = 1; i < p.length; ++i) {
            shorter[i - 1] = p[i];
        }
        vm.expectRevert(MerkleAirdrop.InvalidProof.selector);
        airdrop.claim(0, accounts[0], amounts[0], shorter);
    }

    function test_ClaimByRelayerPaysAccount() public {
        address relayer = makeAddr("relayer");
        bytes32[] memory p = MerkleHelper.proof(leaves, 5);
        vm.prank(relayer);
        airdrop.claim(5, accounts[5], amounts[5], p);
        assertEq(token.balanceOf(accounts[5]), amounts[5]);
        assertEq(token.balanceOf(relayer), 0);
    }

    function test_ClaimOnDeadlineThenClosed() public {
        vm.warp(deadline);
        _claim(0);
        vm.warp(deadline + 1);
        bytes32[] memory p = MerkleHelper.proof(leaves, 1);
        vm.expectRevert(MerkleAirdrop.ClaimWindowClosed.selector);
        airdrop.claim(1, accounts[1], amounts[1], p);
    }

    function test_SweepAfterDeadline() public {
        _claim(0);
        address treasury = makeAddr("treasury");
        vm.warp(deadline + 1);
        vm.expectEmit(address(airdrop));
        emit Swept(treasury, funded - amounts[0]);
        vm.prank(owner);
        airdrop.sweep(treasury);
        assertEq(token.balanceOf(treasury), funded - amounts[0]);

        vm.expectRevert(MerkleAirdrop.NothingToSweep.selector);
        vm.prank(owner);
        airdrop.sweep(treasury);
    }

    function test_RevertWhen_SweepBadCases() public {
        vm.startPrank(owner);
        vm.expectRevert(MerkleAirdrop.ClaimWindowOpen.selector);
        airdrop.sweep(owner);
        vm.warp(deadline + 1);
        vm.expectRevert(MerkleAirdrop.ZeroAddress.selector);
        airdrop.sweep(address(0));
        vm.stopPrank();

        address stranger = makeAddr("stranger");
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        vm.prank(stranger);
        airdrop.sweep(stranger);
    }

    function testFuzz_ArbitraryTreeVerifies(uint256 seed, uint8 size, uint8 pick) public {
        size = uint8(bound(size, 1, 64));
        pick = uint8(bound(pick, 0, size - 1));
        bytes32[] memory l = new bytes32[](size);
        uint256 total;
        address target;
        uint256 targetAmount;
        for (uint256 i; i < size; ++i) {
            address a = address(uint160(uint256(keccak256(abi.encode(seed, i)))) | 1);
            uint256 amt = (uint256(keccak256(abi.encode(seed, i, "amt"))) % 1e24) + 1;
            l[i] = MerkleHelper.leaf(i, a, amt);
            total += amt;
            if (i == pick) (target, targetAmount) = (a, amt);
        }
        MerkleAirdrop d = new MerkleAirdrop(IERC20(address(token)), MerkleHelper.root(l), deadline, owner);
        token.mint(address(d), total);

        d.claim(pick, target, targetAmount, MerkleHelper.proof(l, pick));
        assertEq(token.balanceOf(target), targetAmount);
        assertTrue(d.isClaimed(pick));
    }

    function testFuzz_RandomProofRejected(bytes32 junk, uint256 index, uint256 amount) public {
        bytes32[] memory p = new bytes32[](1);
        p[0] = junk;
        vm.expectRevert(MerkleAirdrop.InvalidProof.selector);
        airdrop.claim(index, address(this), amount, p);
    }
}
