// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Hashes} from "@openzeppelin/contracts/utils/cryptography/Hashes.sol";

/// @notice Builds a sorted-pair Merkle tree in memory (same pairing rule as OpenZeppelin `MerkleProof`)
///         and produces proofs. A node without a sibling is carried up unchanged.
library MerkleHelper {
    /// @dev Leaf encoding used by `MerkleAirdrop`.
    function leaf(uint256 index, address account, uint256 amount) internal pure returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(index, account, amount))));
    }

    function root(bytes32[] memory leaves) internal pure returns (bytes32) {
        require(leaves.length > 0, "empty tree");
        bytes32[] memory layer = leaves;
        while (layer.length > 1) {
            layer = _next(layer);
        }
        return layer[0];
    }

    function proof(bytes32[] memory leaves, uint256 position) internal pure returns (bytes32[] memory out) {
        require(position < leaves.length, "position out of range");
        bytes32[] memory tmp = new bytes32[](256);
        uint256 n;
        bytes32[] memory layer = leaves;
        uint256 pos = position;
        while (layer.length > 1) {
            uint256 sibling = pos ^ 1;
            if (sibling < layer.length) tmp[n++] = layer[sibling];
            layer = _next(layer);
            pos >>= 1;
        }
        out = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            out[i] = tmp[i];
        }
    }

    function _next(bytes32[] memory layer) private pure returns (bytes32[] memory next) {
        next = new bytes32[]((layer.length + 1) / 2);
        for (uint256 i; i < next.length; ++i) {
            uint256 l = 2 * i;
            next[i] = l + 1 < layer.length ? Hashes.commutativeKeccak256(layer[l], layer[l + 1]) : layer[l];
        }
    }
}
