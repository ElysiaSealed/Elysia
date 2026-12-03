// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {DeployElysiaLedger} from "../script/DeployElysiaLedger.s.sol";
import {ElysiaLedger} from "../src/ElysiaLedger.sol";

contract DeployElysiaLedgerTest is Test {
    address deployer = makeAddr("deployer");
    address agent = makeAddr("agent");

    // One test only: vm.setEnv is process-wide, so parallel tests with different values would race.
    function test_run_chainAndRoles() public {
        vm.setEnv("DEPLOYER_ADDRESS", vm.toString(deployer));
        vm.setEnv("AGENT_ADDRESS", vm.toString(agent));
        DeployElysiaLedger script = new DeployElysiaLedger();

        vm.chainId(99801);
        vm.expectRevert(bytes("DeployElysiaLedger: only Elysium mainnet (99901)"));
        script.run();

        vm.chainId(99901);
        ElysiaLedger ledger = script.run();
        assertEq(ledger.owner(), deployer);
        assertEq(ledger.agent(), agent);
        assertEq(ledger.asset(), script.WHYPE());
    }
}
