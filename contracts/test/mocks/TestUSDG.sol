// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// TESTNET ONLY. Mock USDG (6 decimals) to test Pro and Ask ELYSIA payments without real money.
/// faucet() is open to anyone with a per-call limit: DO NOT use on mainnet.
contract TestUSDG is ERC20 {
    uint256 public constant FAUCET_AMOUNT = 1_000 * 1e6;

    constructor() ERC20("Test USDG", "tUSDG") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet() external {
        _mint(msg.sender, FAUCET_AMOUNT);
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
