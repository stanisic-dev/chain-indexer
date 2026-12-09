// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title StakingRewards
/// @author Stanišić (stanisic-dev)
/// @notice Stake one token, earn another, streamed linearly over a reward period
///         (the Synthetix `StakingRewards` model, rewritten for OpenZeppelin 5).
/// @dev Design guarantees:
///      - `withdraw` can never be blocked: there is no pause, no lock and no owner path to staked tokens.
///        `recoverERC20` refuses the staking token outright.
///      - Rewards are funded: `notifyRewardAmount` pulls the reward tokens in, and the contract tracks
///        `rewardReserve`, the amount it still owes (accrued-but-unpaid plus scheduled-but-not-emitted).
///        The reserve is never allowed to exceed the reward token balance, and `recoverERC20` can only
///        take reward tokens above the reserve.
///      - Emissions during a period with nothing staked go to nobody; they are released from the
///        reserve so the owner can recover or re-notify them.
///      The staking and reward tokens must be different, plain ERC-20 tokens.
contract StakingRewards is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Token users stake.
    IERC20 public immutable stakingToken;
    /// @notice Token paid out as rewards.
    IERC20 public immutable rewardsToken;

    /// @notice Timestamp at which the current reward period ends.
    uint256 public periodFinish;
    /// @notice Reward tokens emitted per second during the current period.
    uint256 public rewardRate;
    /// @notice Length of the next reward period in seconds.
    uint256 public rewardsDuration;
    /// @notice Last time `rewardPerTokenStored` was brought up to date.
    uint256 public lastUpdateTime;
    /// @notice Accumulated reward per staked token, scaled by 1e18.
    uint256 public rewardPerTokenStored;
    /// @notice Reward tokens the contract still owes: accrued to stakers but unpaid, plus scheduled.
    uint256 public rewardReserve;

    /// @notice Snapshot of `rewardPerTokenStored` at each account's last update.
    mapping(address account => uint256) public userRewardPerTokenPaid;
    /// @notice Rewards accrued to each account and not yet paid.
    mapping(address account => uint256) public rewards;

    uint256 private _totalSupply;
    mapping(address account => uint256) private _balances;

    /// @notice Emitted when `account` stakes `amount`.
    event Staked(address indexed account, uint256 amount);
    /// @notice Emitted when `account` withdraws `amount` of its stake.
    event Withdrawn(address indexed account, uint256 amount);
    /// @notice Emitted when `account` is paid `reward`.
    event RewardPaid(address indexed account, uint256 reward);
    /// @notice Emitted when the owner funds a new reward amount; `periodFinish` is the new end time.
    event RewardAdded(uint256 reward, uint256 rewardRate, uint256 periodFinish);
    /// @notice Emitted when the owner changes the length of future reward periods.
    event RewardsDurationUpdated(uint256 newDuration);
    /// @notice Emitted when the owner recovers stray tokens.
    event Recovered(address indexed token, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error SameToken();
    error InsufficientBalance(uint256 requested, uint256 available);
    error RewardTooSmall();
    error InsufficientRewardBalance(uint256 reserve, uint256 balance);
    error RewardPeriodActive();
    error CannotRecoverStakingToken();
    error RecoverExceedsUnallocated(uint256 requested, uint256 unallocated);

    /// @param stakingToken_ Token users stake.
    /// @param rewardsToken_ Token paid out as rewards; must differ from `stakingToken_`.
    /// @param rewardsDuration_ Length of a reward period in seconds.
    /// @param initialOwner Account that funds rewards.
    constructor(IERC20 stakingToken_, IERC20 rewardsToken_, uint256 rewardsDuration_, address initialOwner)
        Ownable(initialOwner)
    {
        if (address(stakingToken_) == address(0) || address(rewardsToken_) == address(0)) revert ZeroAddress();
        if (stakingToken_ == rewardsToken_) revert SameToken();
        if (rewardsDuration_ == 0) revert ZeroAmount();
        stakingToken = stakingToken_;
        rewardsToken = rewardsToken_;
        rewardsDuration = rewardsDuration_;
    }

    modifier updateReward(address account) {
        _updateReward(account);
        _;
    }

    // ---------------------------------------------------------------- views

    /// @notice Total amount staked.
    function totalSupply() external view returns (uint256) {
        return _totalSupply;
    }

    /// @notice Amount staked by `account`.
    function balanceOf(address account) external view returns (uint256) {
        return _balances[account];
    }

    /// @notice `block.timestamp`, capped at the end of the current period.
    function lastTimeRewardApplicable() public view returns (uint256) {
        return block.timestamp < periodFinish ? block.timestamp : periodFinish;
    }

    /// @notice Accumulated reward per staked token (1e18 scale) as of now.
    function rewardPerToken() public view returns (uint256) {
        if (_totalSupply == 0) return rewardPerTokenStored;
        return rewardPerTokenStored + ((lastTimeRewardApplicable() - lastUpdateTime) * rewardRate * 1e18) / _totalSupply;
    }

    /// @notice Reward `account` could claim right now.
    function earned(address account) public view returns (uint256) {
        return rewards[account] + (_balances[account] * (rewardPerToken() - userRewardPerTokenPaid[account])) / 1e18;
    }

    /// @notice Total reward the current period emits over its full length.
    function getRewardForDuration() external view returns (uint256) {
        return rewardRate * rewardsDuration;
    }

    // ---------------------------------------------------------- user actions

    /// @notice Stakes `amount` of the staking token.
    function stake(uint256 amount) external nonReentrant updateReward(msg.sender) {
        if (amount == 0) revert ZeroAmount();
        _totalSupply += amount;
        _balances[msg.sender] += amount;
        emit Staked(msg.sender, amount);
        stakingToken.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Withdraws `amount` of the caller's stake. Never paused, never gated by the owner.
    function withdraw(uint256 amount) public nonReentrant updateReward(msg.sender) {
        if (amount == 0) revert ZeroAmount();
        uint256 balance = _balances[msg.sender];
        if (amount > balance) revert InsufficientBalance(amount, balance);
        _totalSupply -= amount;
        _balances[msg.sender] = balance - amount;
        emit Withdrawn(msg.sender, amount);
        stakingToken.safeTransfer(msg.sender, amount);
    }

    /// @notice Pays out the caller's accrued reward, if any.
    function getReward() public nonReentrant updateReward(msg.sender) {
        uint256 reward = rewards[msg.sender];
        if (reward > 0) {
            rewards[msg.sender] = 0;
            rewardReserve -= reward;
            emit RewardPaid(msg.sender, reward);
            rewardsToken.safeTransfer(msg.sender, reward);
        }
    }

    /// @notice Withdraws the whole stake and claims the reward.
    function exit() external {
        withdraw(_balances[msg.sender]);
        getReward();
    }

    // ---------------------------------------------------------- owner actions

    /// @notice Pulls `reward` tokens from the owner and starts (or extends) a reward period of
    ///         `rewardsDuration`. Any unemitted remainder of a running period is rolled in.
    /// @dev Reverts if the resulting obligations would exceed the reward token balance, so the
    ///      reward rate can never promise more than is funded.
    function notifyRewardAmount(uint256 reward) external nonReentrant onlyOwner updateReward(address(0)) {
        if (reward == 0) revert ZeroAmount();
        rewardsToken.safeTransferFrom(msg.sender, address(this), reward);

        uint256 duration = rewardsDuration;
        // `rewardRate` is a whole per-second amount, so `remaining * rewardRate` loses nothing.
        // slither-disable-next-line divide-before-multiply
        uint256 leftover = block.timestamp < periodFinish ? (periodFinish - block.timestamp) * rewardRate : 0;
        if (reward + leftover < duration) revert RewardTooSmall(); // would stream 0 tokens per second
        uint256 newRate = (reward + leftover) / duration;

        // The unemitted part of the old period is replaced by the new schedule. `newRate * duration`
        // rather than `reward + leftover` is reserved on purpose: only a whole number of tokens per
        // second is streamed, so the rounding remainder is never emitted and stays unallocated.
        // slither-disable-next-line divide-before-multiply
        uint256 reserve = rewardReserve - leftover + newRate * duration; // forge-lint: disable-line(divide-before-multiply)
        uint256 balance = rewardsToken.balanceOf(address(this));
        if (reserve > balance) revert InsufficientRewardBalance(reserve, balance);

        rewardReserve = reserve;
        rewardRate = newRate;
        lastUpdateTime = block.timestamp;
        periodFinish = block.timestamp + duration;
        emit RewardAdded(reward, newRate, block.timestamp + duration);
    }

    /// @notice Changes the length of future reward periods. Only allowed between periods.
    function setRewardsDuration(uint256 newDuration) external onlyOwner {
        if (block.timestamp <= periodFinish) revert RewardPeriodActive();
        if (newDuration == 0) revert ZeroAmount();
        rewardsDuration = newDuration;
        emit RewardsDurationUpdated(newDuration);
    }

    /// @notice Sends stray tokens to the owner. The staking token can never be recovered, and only
    ///         reward tokens above `rewardReserve` (unallocated) can be taken.
    function recoverERC20(IERC20 token, uint256 amount) external nonReentrant onlyOwner updateReward(address(0)) {
        if (token == stakingToken) revert CannotRecoverStakingToken();
        if (token == rewardsToken) {
            uint256 unallocated = rewardsToken.balanceOf(address(this)) - rewardReserve;
            if (amount > unallocated) revert RecoverExceedsUnallocated(amount, unallocated);
        }
        emit Recovered(address(token), amount);
        token.safeTransfer(msg.sender, amount);
    }

    // ------------------------------------------------------------- internals

    /// @dev Brings the global accumulator up to date and settles `account` (skipped for address(0)).
    ///      Emissions while nothing is staked are released from the reserve instead of being lost.
    function _updateReward(address account) private {
        uint256 applicable = lastTimeRewardApplicable();
        if (applicable > lastUpdateTime) {
            uint256 emitted = (applicable - lastUpdateTime) * rewardRate;
            if (_totalSupply == 0) {
                rewardReserve -= emitted;
            } else {
                rewardPerTokenStored += (emitted * 1e18) / _totalSupply;
            }
        }
        lastUpdateTime = applicable;
        if (account != address(0)) {
            rewards[account] = earned(account);
            userRewardPerTokenPaid[account] = rewardPerTokenStored;
        }
    }
}
