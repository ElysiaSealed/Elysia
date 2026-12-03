// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ElysiaLedger} from "../src/ElysiaLedger.sol";

contract ElysiaLedgerTest is Test {
    ElysiaLedger ledger;

    address owner = makeAddr("owner");
    address agent = makeAddr("agent");
    address asset = makeAddr("whype");

    string constant TEXT = "HYPE closes higher in 24 hours";
    bytes32 constant SALT = bytes32(uint256(0xabc));
    uint32 constant HORIZON = 1 days;
    uint64 constant HOUR = 1 hours;
    uint64 constant T0 = 1_800_000_000 - (1_800_000_000 % 3600) + 600; // 10 minutes past an hour

    function setUp() public {
        vm.warp(T0);
        ledger = new ElysiaLedger(owner, agent, asset);
    }

    function _hash(uint8 dir, uint32 horizon) internal view returns (bytes32) {
        return keccak256(abi.encode(TEXT, asset, dir, horizon, SALT));
    }

    function _commit(uint8 dir) internal returns (uint256 id, uint64 endAt) {
        vm.prank(agent);
        id = ledger.commit(_hash(dir, HORIZON), HORIZON);
        (, endAt) = ledger.candleTimes(uint64(block.timestamp), HORIZON);
    }

    function _reveal(uint256 id, uint8 dir, uint64 start, uint64 end) internal {
        vm.prank(agent);
        ledger.reveal(id, TEXT, dir, SALT, start, end);
    }

    function _revealAtEnd(uint8 dir, uint64 start, uint64 end) internal returns (uint256 id) {
        uint64 endAt;
        (id, endAt) = _commit(dir);
        vm.warp(endAt);
        _reveal(id, dir, start, end);
    }

    // ---------------------------------------------------------------- candle times

    function test_candleTimes_nextBoundaries() public view {
        (uint64 startAt, uint64 endAt) = ledger.candleTimes(T0, HORIZON);
        assertEq(startAt, T0 + 3000);
        assertEq(endAt, startAt + HORIZON);
    }

    function test_candleTimes_commitOnBoundaryUsesTheNextCandle() public view {
        uint64 onHour = T0 - 600;
        (uint64 startAt,) = ledger.candleTimes(onHour, HORIZON);
        assertEq(startAt, onHour + HOUR);
    }

    function testFuzz_candleTimes(uint64 committedAt, uint32 horizon) public view {
        committedAt = uint64(bound(committedAt, 1, 4_000_000_000));
        horizon = uint32(bound(horizon, ledger.MIN_HORIZON(), ledger.MAX_HORIZON()));
        (uint64 startAt, uint64 endAt) = ledger.candleTimes(committedAt, horizon);
        assertEq(startAt % HOUR, 0);
        assertEq(endAt % HOUR, 0);
        assertGt(startAt, committedAt);
        assertLe(startAt - committedAt, HOUR);
        assertGt(endAt, committedAt + horizon);
        assertLe(endAt - committedAt - horizon, HOUR);
        assertGt(endAt, startAt);
    }

    // ---------------------------------------------------------------- reveal

    function test_reveal_upWins() public {
        uint256 id = _revealAtEnd(1, 60e8, 66e8);
        ElysiaLedger.Prediction memory p = ledger.getPrediction(id);
        assertTrue(p.revealed);
        assertTrue(p.won);
        assertEq(p.returnBps, 1000);
        assertEq(ledger.winCount(), 1);
        assertEq(ledger.revealCount(), 1);
        assertEq(ledger.sumReturnBps(), 1000);
    }

    function test_reveal_downWinsCountsPositive() public {
        _revealAtEnd(2, 60e8, 54e8);
        assertEq(ledger.winCount(), 1);
        assertEq(ledger.sumReturnBps(), 1000);
    }

    function test_reveal_wrongDirectionAndFlatLose() public {
        _revealAtEnd(1, 60e8, 54e8);
        assertEq(ledger.winCount(), 0);
        assertEq(ledger.sumReturnBps(), -1000);

        vm.prank(agent);
        uint256 id = ledger.commit(_hash(2, HORIZON), HORIZON);
        vm.warp(block.timestamp + HORIZON + HOUR);
        _reveal(id, 2, 60e8, 60e8);
        assertEq(ledger.winCount(), 0);
    }

    function test_reveal_minMoveIsSnapshottedAtCommit() public {
        vm.prank(owner);
        ledger.setMinMoveBps(2000);
        (uint256 id, uint64 endAt) = _commit(1);
        vm.prank(owner);
        ledger.setMinMoveBps(0);
        vm.warp(endAt);
        _reveal(id, 1, 60e8, 66e8);
        assertFalse(ledger.getPrediction(id).won);
    }

    function test_reveal_extremePricesDoNotOverflow() public {
        _revealAtEnd(1, 1, type(uint64).max);
        assertEq(ledger.winCount(), 1);
    }

    function test_reveal_beforeEndCandleReverts() public {
        (uint256 id, uint64 endAt) = _commit(1);
        vm.warp(endAt - 1);
        vm.expectRevert(ElysiaLedger.NotMatured.selector);
        _reveal(id, 1, 60e8, 66e8);
    }

    function test_reveal_zeroPriceReverts() public {
        (uint256 id, uint64 endAt) = _commit(1);
        vm.warp(endAt);
        vm.expectRevert(ElysiaLedger.InvalidPrice.selector);
        _reveal(id, 1, 0, 66e8);
        vm.expectRevert(ElysiaLedger.InvalidPrice.selector);
        _reveal(id, 1, 60e8, 0);
    }

    function test_reveal_hashMismatch() public {
        (uint256 id, uint64 endAt) = _commit(1);
        vm.warp(endAt);
        vm.expectRevert(ElysiaLedger.HashMismatch.selector);
        _reveal(id, 2, 60e8, 66e8);
    }

    function test_reveal_twiceReverts() public {
        uint256 id = _revealAtEnd(1, 60e8, 66e8);
        vm.expectRevert(ElysiaLedger.AlreadyRevealed.selector);
        _reveal(id, 1, 60e8, 66e8);
    }

    function test_reveal_unknownPrediction() public {
        vm.expectRevert(ElysiaLedger.UnknownPrediction.selector);
        _reveal(7, 1, 60e8, 66e8);
    }

    function test_reveal_invalidDirection() public {
        vm.startPrank(agent);
        uint256 id = ledger.commit(_hash(3, HORIZON), HORIZON);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ElysiaLedger.InvalidDirection.selector);
        ledger.reveal(id, TEXT, 3, SALT, 1, 2);
        vm.stopPrank();
    }

    function test_commit_rejectsInvalidHorizon() public {
        uint32[4] memory bad = [uint32(0), 59 minutes, 90 minutes, 31 days];
        vm.startPrank(agent);
        for (uint256 i = 0; i < bad.length; i++) {
            vm.expectRevert(ElysiaLedger.InvalidHorizon.selector);
            ledger.commit(_hash(1, bad[i]), bad[i]);
        }
        vm.stopPrank();
    }

    function test_commit_publishesHorizonButNotDirection() public {
        vm.expectEmit(address(ledger));
        emit ElysiaLedger.Committed(0, _hash(1, HORIZON), uint64(block.timestamp), HORIZON);
        (uint256 id,) = _commit(1);
        ElysiaLedger.Prediction memory p = ledger.getPrediction(id);
        assertEq(p.horizon, HORIZON);
        assertEq(p.direction, 0);
    }

    function test_reveal_horizonDifferentFromHashedOneNeverReveals() public {
        vm.prank(agent);
        uint256 id = ledger.commit(_hash(1, HORIZON), 2 hours);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(ElysiaLedger.HashMismatch.selector);
        _reveal(id, 1, 60e8, 66e8);
    }

    function test_reveal_windowBoundary() public {
        (uint256 id, uint64 endAt) = _commit(1);
        vm.warp(uint256(endAt) + ledger.REVEAL_WINDOW() + 1);
        vm.expectRevert(ElysiaLedger.RevealExpired.selector);
        _reveal(id, 1, 60e8, 66e8);
        vm.warp(uint256(endAt) + ledger.REVEAL_WINDOW());
        _reveal(id, 1, 60e8, 66e8);
        assertEq(ledger.revealCount(), 1);
    }

    function test_reveal_subBasisPointMoveStillCountsDirection() public {
        _revealAtEnd(1, 6_000_000_000, 6_000_500_000);
        assertEq(ledger.winCount(), 1);
        assertEq(ledger.sumReturnBps(), 0);
    }

    function test_reveal_emitsEverythingNeededToVerify() public {
        (uint256 id, uint64 endAt) = _commit(1);
        (uint64 startAt,) = ledger.candleTimes(uint64(block.timestamp), HORIZON);
        vm.warp(endAt);
        vm.expectEmit(address(ledger));
        emit ElysiaLedger.Revealed(id, TEXT, asset, 1, HORIZON, SALT, startAt, endAt, 60e8, 66e8, 1000, 0, true);
        _reveal(id, 1, 60e8, 66e8);
    }

    // ---------------------------------------------------------------- commit and access

    function test_commit_rejectsZeroAndDuplicateHash() public {
        vm.startPrank(agent);
        vm.expectRevert(ElysiaLedger.ZeroHash.selector);
        ledger.commit(bytes32(0), HORIZON);
        ledger.commit(_hash(1, HORIZON), HORIZON);
        vm.expectRevert(ElysiaLedger.HashAlreadyCommitted.selector);
        ledger.commit(_hash(1, HORIZON), HORIZON);
        vm.stopPrank();
    }

    function test_onlyAgentCanCommitAndReveal() public {
        vm.startPrank(owner);
        vm.expectRevert(ElysiaLedger.NotAgent.selector);
        ledger.commit(_hash(1, HORIZON), HORIZON);
        vm.expectRevert(ElysiaLedger.NotAgent.selector);
        ledger.reveal(0, TEXT, 1, SALT, 1, 2);
        vm.stopPrank();
    }

    function test_onlyOwnerCanAdminister() public {
        vm.startPrank(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        ledger.setAgent(agent);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, agent));
        ledger.setMinMoveBps(1);
        vm.stopPrank();
    }

    function test_setAgent_rotatesAccess() public {
        address next = makeAddr("next");
        vm.prank(owner);
        ledger.setAgent(next);
        vm.prank(agent);
        vm.expectRevert(ElysiaLedger.NotAgent.selector);
        ledger.commit(_hash(1, HORIZON), HORIZON);
        vm.prank(next);
        ledger.commit(_hash(1, HORIZON), HORIZON);
    }

    function test_zeroAddressesAndRenounceRejected() public {
        vm.expectRevert(ElysiaLedger.ZeroAddress.selector);
        new ElysiaLedger(owner, address(0), asset);
        vm.expectRevert(ElysiaLedger.ZeroAddress.selector);
        new ElysiaLedger(owner, agent, address(0));
        vm.startPrank(owner);
        vm.expectRevert(ElysiaLedger.ZeroAddress.selector);
        ledger.setAgent(address(0));
        vm.expectRevert(ElysiaLedger.RenounceDisabled.selector);
        ledger.renounceOwnership();
        vm.stopPrank();
    }

    function test_rejectsValue() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(ledger).call{value: 1}("");
        assertFalse(ok);
    }
}
