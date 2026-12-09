// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title TokenVesting
/// @author Stanišić (stanisic-dev)
/// @notice Holds one ERC-20 token and releases it to beneficiaries on linear schedules with a cliff.
/// @dev Each schedule is funded when it is created (the owner's tokens are pulled in). Nothing vests
///      before the cliff; between the cliff and `start + duration` the vested amount grows linearly
///      from `start`, so the cliff releases the time-proportional amount at once.
///      A revocable schedule can be revoked by the owner: the unvested part goes back to the owner and
///      the part that had vested at that moment stays claimable by the beneficiary.
///      Only plain ERC-20 tokens are supported (no fee-on-transfer or rebasing tokens).
contract TokenVesting is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice A single vesting schedule.
    /// @param beneficiary Receiver of the vested tokens.
    /// @param start Timestamp from which tokens start vesting linearly.
    /// @param cliff Absolute timestamp before which nothing can be released.
    /// @param duration Length of the full vesting period in seconds.
    /// @param revocable Whether the owner may revoke the schedule.
    /// @param revoked Whether the schedule has been revoked.
    /// @param total Total amount of the schedule (after a revoke: the amount that had vested).
    /// @param released Amount already sent to the beneficiary.
    struct Schedule {
        address beneficiary;
        uint64 start;
        uint64 cliff;
        uint64 duration;
        bool revocable;
        bool revoked;
        uint256 total;
        uint256 released;
    }

    /// @notice The vested token.
    IERC20 public immutable token;

    /// @notice Number of schedules created so far; schedule ids run from 0 to `scheduleCount - 1`.
    uint256 public scheduleCount;

    /// @notice Sum of `total - released` over all schedules: tokens this contract still owes.
    uint256 public totalOutstanding;

    mapping(uint256 scheduleId => Schedule) private _schedules;

    /// @notice Emitted when a schedule is created and funded.
    event VestingCreated(
        uint256 indexed scheduleId,
        address indexed beneficiary,
        uint256 amount,
        uint64 start,
        uint64 cliff,
        uint64 duration,
        bool revocable
    );

    /// @notice Emitted when vested tokens are sent to a beneficiary.
    event TokensReleased(uint256 indexed scheduleId, address indexed beneficiary, uint256 amount);

    /// @notice Emitted when the owner revokes a schedule; `unvestedReturned` went back to the owner.
    event VestingRevoked(uint256 indexed scheduleId, uint256 vestedAmount, uint256 unvestedReturned);

    error ZeroAddress();
    error ZeroAmount();
    error ZeroDuration();
    error CliffLongerThanDuration();
    error UnknownSchedule(uint256 scheduleId);
    error NotRevocable(uint256 scheduleId);
    error AlreadyRevoked(uint256 scheduleId);
    error NothingToRelease(uint256 scheduleId);

    /// @param token_ The ERC-20 token to vest.
    /// @param initialOwner Account that creates and may revoke schedules.
    constructor(IERC20 token_, address initialOwner) Ownable(initialOwner) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Creates a schedule and pulls `amount` tokens from the owner.
    /// @param beneficiary Receiver of the vested tokens.
    /// @param amount Total amount to vest.
    /// @param start Vesting start timestamp (may be in the past or the future).
    /// @param cliffDuration Seconds after `start` before anything can be released.
    /// @param duration Full vesting period in seconds.
    /// @param revocable Whether the owner may revoke the schedule later.
    /// @return scheduleId Id of the new schedule.
    function createVesting(
        address beneficiary,
        uint256 amount,
        uint64 start,
        uint64 cliffDuration,
        uint64 duration,
        bool revocable
    ) external nonReentrant onlyOwner returns (uint256 scheduleId) {
        if (beneficiary == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (duration == 0) revert ZeroDuration();
        if (cliffDuration > duration) revert CliffLongerThanDuration();

        scheduleId = scheduleCount++;
        uint64 cliff = start + cliffDuration;
        _schedules[scheduleId] = Schedule({
            beneficiary: beneficiary,
            start: start,
            cliff: cliff,
            duration: duration,
            revocable: revocable,
            revoked: false,
            total: amount,
            released: 0
        });
        totalOutstanding += amount;

        emit VestingCreated(scheduleId, beneficiary, amount, start, cliff, duration, revocable);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Sends everything that is vested and not yet released to the schedule's beneficiary.
    /// @dev Anyone may call this; the tokens always go to the beneficiary.
    /// @param scheduleId Schedule to release from.
    /// @return amount Amount released.
    function release(uint256 scheduleId) external nonReentrant returns (uint256 amount) {
        Schedule storage s = _get(scheduleId);
        amount = _vested(s, block.timestamp) - s.released;
        // Not a balance check: zero simply means nothing new has vested. Never manipulable by donations.
        // slither-disable-next-line incorrect-equality
        if (amount == 0) revert NothingToRelease(scheduleId);

        s.released += amount;
        totalOutstanding -= amount;

        emit TokensReleased(scheduleId, s.beneficiary, amount);
        token.safeTransfer(s.beneficiary, amount);
    }

    /// @notice Revokes a revocable schedule. The unvested part goes back to the owner; the vested
    ///         part stays in the contract and remains releasable by the beneficiary.
    /// @param scheduleId Schedule to revoke.
    /// @return unvested Amount returned to the owner.
    function revoke(uint256 scheduleId) external nonReentrant onlyOwner returns (uint256 unvested) {
        Schedule storage s = _get(scheduleId);
        if (!s.revocable) revert NotRevocable(scheduleId);
        if (s.revoked) revert AlreadyRevoked(scheduleId);

        uint256 vested = _vested(s, block.timestamp);
        unvested = s.total - vested;

        s.revoked = true;
        s.total = vested;
        totalOutstanding -= unvested;

        emit VestingRevoked(scheduleId, vested, unvested);
        if (unvested > 0) token.safeTransfer(msg.sender, unvested);
    }

    /// @notice Returns a schedule.
    function getSchedule(uint256 scheduleId) external view returns (Schedule memory) {
        return _get(scheduleId);
    }

    /// @notice Amount vested by `timestamp` (including what was already released).
    function vestedAmount(uint256 scheduleId, uint64 timestamp) external view returns (uint256) {
        return _vested(_get(scheduleId), timestamp);
    }

    /// @notice Amount that `release` would send right now.
    function releasable(uint256 scheduleId) external view returns (uint256) {
        Schedule storage s = _get(scheduleId);
        return _vested(s, block.timestamp) - s.released;
    }

    function _get(uint256 scheduleId) private view returns (Schedule storage s) {
        if (scheduleId >= scheduleCount) revert UnknownSchedule(scheduleId);
        s = _schedules[scheduleId];
    }

    /// @dev Linear vesting from `start`, gated by the cliff. A revoked schedule is frozen at `total`.
    function _vested(Schedule storage s, uint256 timestamp) private view returns (uint256) {
        if (s.revoked) return s.total;
        if (timestamp < s.cliff) return 0;
        uint256 end = uint256(s.start) + s.duration;
        if (timestamp >= end) return s.total;
        return (s.total * (timestamp - s.start)) / s.duration;
    }
}
