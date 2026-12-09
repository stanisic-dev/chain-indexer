# contracts

A small Solidity suite the indexer in this repo watches: token vesting, staking rewards, a timelock
and a Merkle airdrop. Built on OpenZeppelin 5.1 with Foundry, solc 0.8.24.

I kept each contract short enough to read in one sitting. Every owner power is listed below, and
every guarantee I claim has a test that tries to break it.

## Contracts

| Contract | What it does |
| --- | --- |
| `TokenVesting` | Holds one ERC-20 and pays it out on linear schedules with a cliff. Many schedules per contract, each funded when created. A schedule marked revocable can be revoked: the unvested part goes back to the owner, the vested part stays claimable. `release(id)` can be called by anyone and always pays the beneficiary. |
| `StakingRewards` | Synthetix-style staking: stake token A, earn token B streamed over a reward period. `notifyRewardAmount` pulls the reward in and refuses to promise more than the contract holds. Withdrawals have no pause and no owner gate. `recoverERC20` refuses the staking token and can only take reward tokens nobody is owed. |
| `Timelock` | OpenZeppelin `TimelockController` that administers itself (no separate admin), requires at least one non-zero proposer and a delay of at least one minute. An empty executor list means anyone may execute a ready operation. Meant to own the other contracts. |
| `MerkleAirdrop` | Claims against a Merkle root of `(index, account, amount)` leaves, using OpenZeppelin's standard double-hashed leaf. One claim per index (bitmap). After the deadline the owner can sweep what is left, and that is the owner's only power. |
| `mocks/MockERC20` | Freely mintable token for tests and the local demo. Not for real networks. |
| `demo/DemoPool` | Constant-product pool for the local demo. It emits the Uniswap V3 `Swap` event, so the indexer decodes it like a real pool. Not for real networks. |

All owned contracts use `Ownable2Step`, so handing ownership to the timelock (or anyone) needs an
`acceptOwnership` call from the new owner. Token transfers go through `SafeERC20`; state-changing
functions that move tokens are `nonReentrant`. Fee-on-transfer and rebasing tokens are not supported;
`StakingRewards` detects a short reward delivery and reverts.

### Owner powers, in full

- `TokenVesting`: create schedules (funded from the owner), revoke revocable schedules.
- `StakingRewards`: fund rewards, change the period length between periods, recover stray tokens
  (never the staking token, never allocated rewards).
- `MerkleAirdrop`: sweep the remainder after the claim deadline.
- `Timelock`: proposers schedule and cancel, executors execute after the delay. Role and delay changes
  go through the delay too.

## Invariants

Tested with handler-based invariant runs (128 runs × depth 64, 8,192 calls per suite, zero reverts):

**StakingRewards**
1. Σ user balances == `totalSupply` == staking tokens held by the contract.
2. Every staker can withdraw their full balance at any point, and no withdrawal attempted by the
   handler ever failed.
3. Rewards paid ≤ rewards funded; `rewardReserve` ≤ reward token balance; reward balance ==
   funded − paid − recovered.
4. Σ `earned` over all stakers ≤ `rewardReserve`.

**TokenVesting**
5. For every schedule: released ≤ vested ≤ total.
6. Token balance + released == funded (net of revokes), and `totalOutstanding` == token balance.

**MerkleAirdrop**
7. Total claimed ≤ funded, and balance + claimed == funded.
8. No index is ever paid twice, and the bitmap agrees with the successful claims.

## Running

From the repo root:

```sh
npm run contracts:test       # forge test
npm run contracts:coverage   # forge coverage over src/
```

Or from `contracts/` with Foundry installed: `forge build`, `forge test`, `forge snapshot --check`.

OpenZeppelin comes from npm (pinned to 5.1.0), so run `npm install` at the root first.
`lib/openzeppelin-contracts` is a symlink into `node_modules`: `forge coverage` rejects sources it
reaches through a `../` path, so imports have to resolve inside this folder.

## Tests and coverage

80 tests: 70 unit tests, 7 fuzz tests (512 runs each, fixed seed) plus 3 invariant suites with the 8
invariants above. Merkle trees in tests are built by a small Solidity helper (`test/utils/MerkleHelper.sol`)
using the same sorted-pair hashing as `MerkleProof`.

`forge coverage --no-match-coverage '(script|test)/'`:

| File | Lines | Statements | Branches | Functions |
| --- | --- | --- | --- | --- |
| `MerkleAirdrop.sol` | 100 % (24/24) | 100 % (31/31) | 100 % (8/8) | 100 % (4/4) |
| `StakingRewards.sol` | 100 % (84/84) | 100 % (101/101) | 100 % (20/20) | 100 % (16/16) |
| `Timelock.sol` | 100 % (13/13) | 100 % (17/17) | 100 % (4/4) | 100 % (3/3) |
| `TokenVesting.sol` | 100 % (49/49) | 100 % (62/62) | 100 % (13/13) | 100 % (9/9) |
| `mocks/MockERC20.sol` | 100 % (6/6) | 100 % (3/3) | n/a | 100 % (3/3) |
| **Total** | **100 % (176/176)** | **100 % (214/214)** | **100 % (45/45)** | **100 % (35/35)** |

## Gas

`.gas-snapshot` is committed; `forge snapshot --check` fails when a change moves gas. The fuzz seed is
fixed in `foundry.toml` so the fuzz averages are reproducible. Typical costs from `forge test --gas-report`
(median): `stake` 120k, `withdraw` 70k, `getReward` 149k, `notifyRewardAmount` 159k, `createVesting` 184k,
`release` 65k, `claim` 71k.

## Demo deployment (local anvil only)

`script/DeployDemo.s.sol` deploys two mock tokens and all four contracts, creates two vesting
schedules, funds a reward period, stakes, claims one airdrop leaf, and schedules the timelock's
`acceptOwnership` of the staking contract. It reverts on any chain id other than 31337.

```sh
anvil &
forge script script/DeployDemo.s.sol --rpc-url http://127.0.0.1:8545 --broadcast \
  --private-key 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
```

That key is anvil's public default dev account. The script logs every address and also returns them.

## Slither

Slither 0.11.6 with `slither.config.json`: no high or medium findings, 11 low `timestamp` results that
are expected for time-based contracts. Details and the reasoning for each inline suppression are in
[SLITHER.md](SLITHER.md).
