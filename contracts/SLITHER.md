# Slither

Run from `contracts/` (the config filters `lib/`, `node_modules/`, `test/` and `script/`):

```sh
python3 -m venv /tmp/slither-venv && /tmp/slither-venv/bin/pip install slither-analyzer solc-select
/tmp/slither-venv/bin/slither . --config-file slither.config.json
```

Last run: Slither 0.11.6, 102 detectors, 31 contracts analysed (sources plus the OpenZeppelin
dependencies they pull in). `fail_on` is set to `medium`, so the command exits non-zero on any
medium or high finding.

## Result

No high or medium findings. 11 results remain, all of them the low-severity `timestamp` detector.

## Fixed or rewritten during review

| Detector | Where | What I did |
| --- | --- | --- |
| `incorrect-equality` (medium) | `StakingRewards.notifyRewardAmount` (`newRate == 0`) | Replaced with `reward + leftover < duration`, checked before the division. Same meaning, clearer intent. |
| `divide-before-multiply` (medium) | `StakingRewards.notifyRewardAmount` | Kept the arithmetic (see below) and added a targeted `slither-disable-next-line` with the reason next to it. |
| `incorrect-equality` (medium) | `TokenVesting.release`, `MerkleAirdrop.sweep` (`amount == 0`) | False positive, suppressed inline with the reason. |
| `weak-prng` (high) | an intermediate rewrite of `notifyRewardAmount` that used `%` | Reverted that rewrite; the shipped code has no modulo. |

### Why the remaining suppressions are safe

- **`divide-before-multiply` in `notifyRewardAmount`.** `rewardRate = (reward + leftover) / duration`
  is deliberately floored: rewards are streamed as a whole number of tokens per second. The contract
  then reserves exactly `rewardRate * duration`, which is what will actually be emitted, so the
  rounding remainder stays *unallocated* (and recoverable) instead of being promised to stakers.
  `leftover = remaining * rewardRate` multiplies an already-whole per-second rate, so nothing is lost
  there either. The invariant suite checks `earned` totals never exceed the reserve and the reserve
  never exceeds the balance.
- **`incorrect-equality` on `amount == 0`.** In `TokenVesting.release` the value is
  `vested - released`, not a token balance, so a donation cannot influence it. In `MerkleAirdrop.sweep`
  it is the balance, but a donation can only make it non-zero, and then it is swept like everything
  else. Neither check guards anything an attacker could want to block.

## Accepted low findings: `timestamp`

Every hit is a comparison against `block.timestamp` that the feature is built on: vesting cliffs and
end times, reward period boundaries, the airdrop claim deadline. A proposer can skew a timestamp by a
few seconds at most; on schedules measured in days or months that moves a payout by a few seconds'
worth of tokens and cannot move anyone's entitlement past its total. No randomness or auction
ordering depends on the timestamp.

## Forge lint

`forge build` runs forge-lint as well. `block-timestamp` is excluded in `foundry.toml` for the reason
above, tests and scripts are not linted (they warp time on purpose), and three single-line
`forge-lint: disable-line` comments cover the same `divide-before-multiply` case, a
`require-revert-in-loop` in the `Timelock` constructor's input check, and a `reentrancy-events` false
positive in `MerkleAirdrop.claim` (the only call before the event is the internal `MerkleProof`
library).
