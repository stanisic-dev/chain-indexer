// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {BitMaps} from "@openzeppelin/contracts/utils/structs/BitMaps.sol";

/// @title MerkleAirdrop
/// @author Stanišić (stanisic-dev)
/// @notice Distributes a fixed token allocation to a list committed to as a Merkle root.
/// @dev Leaves follow the OpenZeppelin StandardMerkleTree encoding for `(uint256 index, address account,
///      uint256 amount)`: `keccak256(bytes.concat(keccak256(abi.encode(index, account, amount))))`.
///      Pairs are hashed sorted (`MerkleProof` default). The double hash keeps a 64-byte inner node from
///      ever being accepted as a leaf.
///      Each index can be claimed once (tracked in a bitmap). Claims are open until `claimDeadline`;
///      after it the owner may sweep whatever is left. The owner has no other way to move tokens.
///      Anyone may submit a claim; tokens always go to the account in the leaf.
contract MerkleAirdrop is Ownable2Step {
    using SafeERC20 for IERC20;
    using BitMaps for BitMaps.BitMap;

    /// @notice Token being distributed.
    IERC20 public immutable token;
    /// @notice Root of the (index, account, amount) tree.
    bytes32 public immutable merkleRoot;
    /// @notice Last timestamp at which claims are accepted; sweeping is allowed after it.
    uint256 public immutable claimDeadline;

    /// @notice Sum of all amounts claimed so far.
    uint256 public totalClaimed;

    BitMaps.BitMap private _claimed;

    /// @notice Emitted when the leaf at `index` is claimed.
    event Claimed(uint256 indexed index, address indexed account, uint256 amount);
    /// @notice Emitted when the owner sweeps the unclaimed remainder after the deadline.
    event Swept(address indexed to, uint256 amount);

    error ZeroAddress();
    error DeadlineInPast();
    error AlreadyClaimed(uint256 index);
    error InvalidProof();
    error ClaimWindowClosed();
    error ClaimWindowOpen();
    error NothingToSweep();

    /// @param token_ Token to distribute (fund the contract by plain transfer after deployment).
    /// @param merkleRoot_ Root of the allocation tree.
    /// @param claimDeadline_ Last timestamp at which claims are accepted; must be in the future.
    /// @param initialOwner Account allowed to sweep after the deadline.
    constructor(IERC20 token_, bytes32 merkleRoot_, uint256 claimDeadline_, address initialOwner)
        Ownable(initialOwner)
    {
        if (address(token_) == address(0)) revert ZeroAddress();
        if (claimDeadline_ <= block.timestamp) revert DeadlineInPast();
        token = token_;
        merkleRoot = merkleRoot_;
        claimDeadline = claimDeadline_;
    }

    /// @notice Whether the leaf at `index` has been claimed.
    function isClaimed(uint256 index) external view returns (bool) {
        return _claimed.get(index);
    }

    /// @notice Claims the allocation of leaf `index` for `account`.
    /// @param index Leaf index in the allocation list.
    /// @param account Receiver named in the leaf.
    /// @param amount Amount named in the leaf.
    /// @param proof Merkle proof for the leaf.
    function claim(uint256 index, address account, uint256 amount, bytes32[] calldata proof) external {
        if (block.timestamp > claimDeadline) revert ClaimWindowClosed();
        if (_claimed.get(index)) revert AlreadyClaimed(index);

        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(index, account, amount))));
        if (!MerkleProof.verifyCalldata(proof, merkleRoot, leaf)) revert InvalidProof();

        _claimed.set(index);
        totalClaimed += amount;
        emit Claimed(index, account, amount); // forge-lint: disable-line(reentrancy-events)
        token.safeTransfer(account, amount);
    }

    /// @notice After the deadline, sends every remaining token to `to`.
    function sweep(address to) external onlyOwner {
        if (block.timestamp <= claimDeadline) revert ClaimWindowOpen();
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = token.balanceOf(address(this));
        // A donation can only make the balance non-zero, which sweeps it too; nothing to grief.
        // slither-disable-next-line incorrect-equality
        if (amount == 0) revert NothingToSweep();
        emit Swept(to, amount);
        token.safeTransfer(to, amount);
    }
}
