// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {ElysiaLedger} from "../src/ElysiaLedger.sol";

/// Env (both required): DEPLOYER_ADDRESS = the Deployer wallet (becomes the owner), AGENT_ADDRESS = the Agent wallet.
/// The script broadcasts from DEPLOYER_ADDRESS explicitly, so the owner can never silently become the default
/// Foundry sender. If the keystore does not hold that address, forge refuses to sign.
/// Elysium mainnet (99901): simulate first without --broadcast and check the logged owner.
/// Broadcasting is a mainnet transaction: only a human runs it, after explicit approval.
contract DeployElysiaLedger is Script {
    /// Wrapped HYPE on Elysium, used as the asset identifier (symbol WHYPE, 18 decimals, checked on-chain 2026-12-03).
    address public constant WHYPE = 0xbA876237B0F021A6c6D852d6c26E107997cC5E81;

    function run() external returns (ElysiaLedger ledger) {
        require(block.chainid == 99901, "DeployElysiaLedger: only Elysium mainnet (99901)");
        address deployer = vm.envAddress("DEPLOYER_ADDRESS");
        address agent = vm.envAddress("AGENT_ADDRESS");
        require(deployer != address(0) && agent != address(0), "DeployElysiaLedger: zero address");
        require(deployer != agent, "DeployElysiaLedger: deployer and agent must differ");

        vm.startBroadcast(deployer);
        ledger = new ElysiaLedger(deployer, agent, WHYPE);
        vm.stopBroadcast();

        require(ledger.owner() == deployer, "DeployElysiaLedger: owner mismatch");
        require(ledger.agent() == agent, "DeployElysiaLedger: agent mismatch");
        console2.log("ElysiaLedger", address(ledger));
        console2.log("owner", ledger.owner());
        console2.log("agent", ledger.agent());
        console2.log("asset", ledger.asset());
    }
}
