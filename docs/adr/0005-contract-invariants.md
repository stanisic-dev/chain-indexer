# ADR 0005 — Contract invariants the test suite enforces

- Status: accepted
- Date: 2026-12-09

## Context

`contracts/` ships four small contracts (TokenVesting, StakingRewards, Timelock, MerkleAirdrop). Unit tests show the
happy paths. What a user actually needs are a few properties that hold in *every* state.

## Decision

Each property below is a Foundry invariant (handler-based, 128 runs × depth 64) or a fuzz test. They explain why
the contracts look the way they do:

| Contract | Property | Test | How the code guarantees it |
|---|---|---|---|
| StakingRewards | **Withdraw is always possible**: every staker can take out the full stake in any reachable state, including when rewards ran dry. | `invariant_EveryoneCanWithdrawEverything` (actually withdraws for every actor, then restores state) | `withdraw` has no pause and no owner gate; it moves only the staking token. Rewards are paid by a separate `getReward`. |
| StakingRewards | Stake conservation: `stakingToken.balanceOf(this) ≥ totalSupply = Σ balances`. | `invariant_StakeConservation` | `recoverERC20` refuses the staking token. |
| StakingRewards | **Rewards are funded**: what the reward rate promises never exceeds the reward tokens held. | `invariant_RewardsBackedAndBounded`, `invariant_EarnedCoveredByReserve`, `testFuzz_RewardsNeverExceedFunding` | `notifyRewardAmount` pulls the tokens first and reverts if the new `rewardReserve` exceeds the balance; `recoverERC20` can only take reward tokens above the reserve. |
| TokenVesting | Conservation: the contract holds at least what it still owes over all schedules. | `invariant_Conservation` | Tokens are pulled when a schedule is created; `revoke` returns only the unvested part and keeps the vested part releasable. |
| TokenVesting | `released ≤ vested ≤ total`, vesting is monotonic, nothing vests before the cliff. | `invariant_ReleasedLeVestedLeTotal`, `testFuzz_VestedIsMonotonicAndBounded`, `testFuzz_ReleaseInStepsSumsToTotal`, `testFuzz_RevokeSplitsExactly` | One linear function (`_vested`) that saturates at the end. |
| MerkleAirdrop | Each leaf pays once, only to its own account; total claimed never exceeds funding. | `invariant_NoDoubleClaim`, `invariant_ClaimedLeFunded`, `testFuzz_RandomProofRejected` | Claimed bitmap; leaf = `keccak256(bytes.concat(keccak256(abi.encode(index, account, amount))))` (double hash: no second preimage with 64-byte inner nodes). |
| Timelock | Nothing executes before its delay; a cancelled operation never executes. | `Timelock.t.sol` unit tests | Thin wrapper over OpenZeppelin `TimelockController`. |

Tooling around them:

- `forge coverage` is at 100 % lines and branches for `src/`.
- `forge snapshot --check` (deterministic tests; fuzz and invariant gas are input-dependent averages) keeps gas changes visible in review.
- Slither runs in CI. There are no high or medium findings; the remaining low ones (timestamp comparisons, which are
  inherent to vesting and reward periods) are listed with a reason in `contracts/SLITHER.md`.

## Consequences

- Features that would break an invariant are out: pausable withdrawals, owner-adjustable vesting after creation,
  claiming rewards in the staking token. Adding one means changing this ADR first.
- The events these contracts emit are part of the indexer's interface. `packages/core/src/abis.ts` mirrors them and
  the devnet tests decode them from a real deployment.
