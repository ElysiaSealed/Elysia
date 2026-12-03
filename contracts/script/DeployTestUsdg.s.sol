// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {TestUSDG} from "../test/mocks/TestUSDG.sol";

/// TESTNET ONLY (46630). Deploys a mock USDG to test Pro and Ask ELYSIA payments. TestUSDG.faucet() is open to anyone.
/// Never run on mainnet: official USDG is used there (chains.ts) and the API rejects other tokens.
/// forge script script/DeployTestUsdg.s.sol --rpc-url https://rpc.testnet.chain.robinhood.com --account deployer --sender <DEPLOYER> --broadcast
contract DeployTestUsdg is Script {
    function run() external {
        require(block.chainid == 46630, "testnet 46630 only");
        vm.startBroadcast();
        TestUSDG usdg = new TestUSDG();
        vm.stopBroadcast();
        console2.log("TestUSDG", address(usdg));
    }
}
