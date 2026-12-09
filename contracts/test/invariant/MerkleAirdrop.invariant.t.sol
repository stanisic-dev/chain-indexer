// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MerkleAirdrop} from "../../src/MerkleAirdrop.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";
import {MerkleHelper} from "../utils/MerkleHelper.sol";

contract AirdropHandler is Test {
    MerkleAirdrop public immutable airdrop;
    bytes32[] internal leaves;
    address[] internal accounts;
    uint256[] internal amounts;

    mapping(uint256 index => uint256) public successfulClaims;
    uint256 public ghostClaimed;
    uint256 public ghostReceived;

    constructor(MockERC20 token, uint256 deadline) {
        for (uint256 i; i < 21; ++i) {
            accounts.push(makeAddr(string.concat("claimer", vm.toString(i))));
            amounts.push((i + 1) * 1 ether);
            leaves.push(MerkleHelper.leaf(i, accounts[i], amounts[i]));
        }
        airdrop = new MerkleAirdrop(IERC20(address(token)), MerkleHelper.root(leaves), deadline, address(this));
    }

    function leafCount() external view returns (uint256) {
        return leaves.length;
    }

    function totalAllocated() external view returns (uint256 sum) {
        for (uint256 i; i < amounts.length; ++i) {
            sum += amounts[i];
        }
    }

    /// Attempts a claim, sometimes with a tampered amount; repeats are expected and must fail.
    function claim(uint256 seed, bool tamper) external {
        uint256 i = seed % leaves.length;
        uint256 amount = tamper ? amounts[i] + 1 : amounts[i];
        IERC20 token = airdrop.token();
        uint256 before = token.balanceOf(accounts[i]);
        try airdrop.claim(i, accounts[i], amount, MerkleHelper.proof(leaves, i)) {
            successfulClaims[i] += 1;
            ghostClaimed += amount;
            ghostReceived += token.balanceOf(accounts[i]) - before;
        } catch {}
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 3 days));
    }
}

contract MerkleAirdropInvariantTest is Test {
    MockERC20 internal token;
    AirdropHandler internal handler;
    MerkleAirdrop internal airdrop;
    uint256 internal funded;

    function setUp() public {
        vm.warp(1_000_000);
        token = new MockERC20("Drop", "DRP", 18);
        handler = new AirdropHandler(token, block.timestamp + 20 days);
        airdrop = handler.airdrop();
        funded = handler.totalAllocated();
        token.mint(address(airdrop), funded);
        targetContract(address(handler));
    }

    /// (e) Total claimed never exceeds the funded allocation, and tokens are conserved.
    function invariant_ClaimedLeFunded() public view {
        assertLe(airdrop.totalClaimed(), funded);
        assertEq(airdrop.totalClaimed(), handler.ghostClaimed());
        assertEq(handler.ghostReceived(), handler.ghostClaimed());
        assertEq(token.balanceOf(address(airdrop)) + airdrop.totalClaimed(), funded);
    }

    /// (e) No leaf is ever paid twice, and the bitmap agrees with the successful claims.
    function invariant_NoDoubleClaim() public view {
        for (uint256 i; i < handler.leafCount(); ++i) {
            uint256 n = handler.successfulClaims(i);
            assertLe(n, 1);
            assertEq(airdrop.isClaimed(i), n == 1);
        }
    }
}
