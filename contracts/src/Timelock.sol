// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";

/// @title Timelock
/// @author Stanišić (stanisic-dev)
/// @notice A self-administered OpenZeppelin `TimelockController`. Intended as the owner of the other
///         contracts in this suite, so every owner action (funding rewards, revoking a vesting,
///         sweeping an airdrop) is public for at least `minDelay` seconds before it can run.
/// @dev Differences from a bare `TimelockController`:
///      - There is no separate admin: the timelock administers itself, so changing roles or the
///        delay must itself go through the delay.
///      - At least one proposer is required and no proposer may be the zero address.
///      - An empty `executors` list is allowed and means "anyone may execute a ready operation"
///        (OpenZeppelin's open-executor role, granted to address(0)).
///      Proposers also receive the canceller role (OpenZeppelin default).
contract Timelock is TimelockController {
    /// @notice Smallest delay this wrapper accepts at deployment.
    uint256 public constant MIN_DELAY_FLOOR = 1 minutes;

    error NoProposers();
    error ZeroProposer();
    error DelayTooShort(uint256 minDelay, uint256 floor);

    /// @param minDelay Initial minimum delay in seconds (at least `MIN_DELAY_FLOOR`).
    /// @param proposers Accounts allowed to schedule and cancel operations.
    /// @param executors Accounts allowed to execute ready operations; empty means anyone.
    constructor(uint256 minDelay, address[] memory proposers, address[] memory executors)
        TimelockController(minDelay, proposers, _executorsOrOpen(executors), address(0))
    {
        if (minDelay < MIN_DELAY_FLOOR) revert DelayTooShort(minDelay, MIN_DELAY_FLOOR);
        if (proposers.length == 0) revert NoProposers();
        for (uint256 i; i < proposers.length; ++i) {
            if (proposers[i] == address(0)) revert ZeroProposer(); // forge-lint: disable-line(require-revert-in-loop)
        }
    }

    /// @notice Convenience view: the id and the earliest execution time a single call would get
    ///         if it were scheduled now with the minimum delay.
    /// @return id Operation id as computed by `hashOperation`.
    /// @return readyAt Timestamp from which the operation could be executed.
    function previewSchedule(address target, uint256 value, bytes calldata data, bytes32 predecessor, bytes32 salt)
        external
        view
        returns (bytes32 id, uint256 readyAt)
    {
        id = hashOperation(target, value, data, predecessor, salt);
        readyAt = block.timestamp + getMinDelay();
    }

    function _executorsOrOpen(address[] memory executors) private pure returns (address[] memory) {
        if (executors.length > 0) return executors;
        address[] memory open = new address[](1);
        return open; // open[0] == address(0): anyone may execute
    }
}
