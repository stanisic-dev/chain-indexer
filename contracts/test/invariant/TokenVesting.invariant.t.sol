// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TokenVesting} from "../../src/TokenVesting.sol";
import {MockERC20} from "../../src/mocks/MockERC20.sol";

contract VestingHandler is Test {
    TokenVesting public immutable vesting;
    MockERC20 public immutable token;
    address public immutable owner;

    address[] internal beneficiaries;
    uint256 public ghostFunded; // created amounts minus what revokes returned
    uint256 public ghostReleased;

    constructor(TokenVesting vesting_, MockERC20 token_, address owner_) {
        vesting = vesting_;
        token = token_;
        owner = owner_;
        for (uint256 i; i < 4; ++i) {
            beneficiaries.push(makeAddr(string.concat("beneficiary", vm.toString(i))));
        }
        vm.prank(owner);
        token.approve(address(vesting), type(uint256).max);
    }

    function create(uint256 seed, uint256 amount, uint256 startOffset, uint256 cliff, uint256 duration, bool revocable)
        external
    {
        if (vesting.scheduleCount() >= 30) return;
        amount = bound(amount, 1, 1e27);
        duration = bound(duration, 1, 4 * 365 days);
        cliff = bound(cliff, 0, duration);
        uint64 start = uint64(bound(startOffset, block.timestamp - 30 days, block.timestamp + 30 days));
        token.mint(owner, amount);
        vm.prank(owner);
        vesting.createVesting(
            beneficiaries[seed % beneficiaries.length], amount, start, uint64(cliff), uint64(duration), revocable
        );
        ghostFunded += amount;
    }

    function release(uint256 seed) external {
        uint256 n = vesting.scheduleCount();
        if (n == 0) return;
        uint256 id = seed % n;
        if (vesting.releasable(id) == 0) return;
        ghostReleased += vesting.release(id);
    }

    function revoke(uint256 seed) external {
        uint256 n = vesting.scheduleCount();
        if (n == 0) return;
        uint256 id = seed % n;
        TokenVesting.Schedule memory s = vesting.getSchedule(id);
        if (!s.revocable || s.revoked) return;
        vm.prank(owner);
        ghostFunded -= vesting.revoke(id);
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 60 days));
    }
}

contract TokenVestingInvariantTest is Test {
    TokenVesting internal vesting;
    MockERC20 internal token;
    VestingHandler internal handler;
    address internal owner = makeAddr("owner");

    function setUp() public {
        vm.warp(100_000_000);
        token = new MockERC20("Vest", "VST", 18);
        vesting = new TokenVesting(IERC20(address(token)), owner);
        handler = new VestingHandler(vesting, token, owner);
        targetContract(address(handler));
    }

    /// (d) released ≤ vested ≤ total for every schedule.
    function invariant_ReleasedLeVestedLeTotal() public view {
        for (uint256 id; id < vesting.scheduleCount(); ++id) {
            TokenVesting.Schedule memory s = vesting.getSchedule(id);
            uint256 vested = vesting.vestedAmount(id, uint64(block.timestamp));
            assertLe(s.released, vested);
            assertLe(vested, s.total);
        }
    }

    /// (d) Conservation: contract balance + everything released == everything funded (net of revokes),
    ///     and the contract holds exactly what it still owes.
    function invariant_Conservation() public view {
        assertEq(token.balanceOf(address(vesting)) + handler.ghostReleased(), handler.ghostFunded());
        assertEq(vesting.totalOutstanding(), token.balanceOf(address(vesting)));
    }
}
