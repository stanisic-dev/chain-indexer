// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

contract MockERC20Test is Test {
    function test_MetadataAndMint() public {
        MockERC20 t = new MockERC20("Demo USD", "dUSD", 6);
        assertEq(t.name(), "Demo USD");
        assertEq(t.symbol(), "dUSD");
        assertEq(t.decimals(), 6);
        t.mint(address(0xBEEF), 42);
        assertEq(t.balanceOf(address(0xBEEF)), 42);
        assertEq(t.totalSupply(), 42);
    }
}
