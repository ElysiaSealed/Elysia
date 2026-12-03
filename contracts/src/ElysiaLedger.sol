// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ElysiaLedger
/// @notice Commit-reveal for Elysia predictions on one asset, for chains without an on-chain price feed.
///         `commit(hash, horizon)` is recorded before posting; `reveal()` runs once the end candle has opened.
///         The horizon is public from the start, the text and direction stay hidden until reveal.
/// @dev TRUST MODEL: the contract proves what was predicted and when. It does NOT verify prices. The agent supplies the
///      start and end price at reveal, and anyone can check them against the public source:
///      the open of the Hyperliquid 1-hour candle (HYPE perpetual) that begins at `startAt` and at `endAt`.
///      Both times are derived from the commit time by this contract; the agent only chooses when to commit.
///      Reveal closes REVEAL_WINDOW after the end candle, while the public data is still available for checking.
///      A prediction that is not revealed in time stays unrevealed for good: compare revealCount with commitCount.
///      Prices use PRICE_DECIMALS decimals.
///      Hash = keccak256(abi.encode(string text, address asset, uint8 direction, uint32 horizon, bytes32 salt)).
contract ElysiaLedger is Ownable2Step {
    uint8 public constant UP = 1;
    uint8 public constant DOWN = 2;
    uint32 public constant MIN_HORIZON = 1 hours;
    /// Kept well inside the period for which the public candle history is available (about 208 days).
    uint32 public constant MAX_HORIZON = 30 days;
    uint32 public constant CANDLE_INTERVAL = 1 hours;
    /// Latest reveal, counted from the open of the end candle.
    uint32 public constant REVEAL_WINDOW = 7 days;
    uint8 public constant PRICE_DECIMALS = 8;

    struct Prediction {
        bytes32 hash;
        uint64 committedAt;
        uint16 minMoveBps; // snapshot taken at commit
        bool revealed;
        bool won;
        uint8 direction;
        uint32 horizon;
        uint64 startPrice;
        uint64 endPrice;
        int256 returnBps;
    }

    /// @notice Identifier of the only predicted asset (part of every commit hash).
    address public immutable asset;

    address public agent;
    uint16 public minMoveBps; // 0 = direction only
    uint256 public commitCount;
    uint256 public revealCount;
    uint256 public winCount;
    int256 public sumReturnBps; // in the direction of the call: a correct "down" call is positive

    mapping(uint256 => Prediction) private _predictions;
    mapping(bytes32 => bool) public hashUsed;

    event Committed(uint256 indexed id, bytes32 indexed hash, uint64 committedAt, uint32 horizon);
    event Revealed(
        uint256 indexed id,
        string text,
        address indexed asset,
        uint8 direction,
        uint32 horizon,
        bytes32 salt,
        uint64 startAt,
        uint64 endAt,
        uint64 startPrice,
        uint64 endPrice,
        int256 returnBps,
        uint16 minMoveBps,
        bool won
    );
    event AgentSet(address indexed agent);
    event MinMoveBpsSet(uint16 minMoveBps);

    error NotAgent();
    error ZeroHash();
    error HashAlreadyCommitted();
    error UnknownPrediction();
    error AlreadyRevealed();
    error HashMismatch();
    error InvalidDirection();
    error InvalidHorizon();
    error NotMatured();
    error InvalidPrice();
    error RevealExpired();
    error ZeroAddress();
    error RenounceDisabled();

    modifier onlyAgent() {
        if (msg.sender != agent) revert NotAgent();
        _;
    }

    constructor(address initialOwner, address initialAgent, address asset_) Ownable(initialOwner) {
        if (initialAgent == address(0) || asset_ == address(0)) revert ZeroAddress();
        agent = initialAgent;
        asset = asset_;
        emit AgentSet(initialAgent);
    }

    // ---------------------------------------------------------------- admin

    /// @dev Disabled: without an owner the agent could not be rotated.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    function setAgent(address newAgent) external onlyOwner {
        if (newAgent == address(0)) revert ZeroAddress();
        agent = newAgent;
        emit AgentSet(newAgent);
    }

    /// @notice Applies to later predictions only; committed ones keep their snapshot.
    function setMinMoveBps(uint16 newMinMoveBps) external onlyOwner {
        minMoveBps = newMinMoveBps;
        emit MinMoveBpsSet(newMinMoveBps);
    }

    // ----------------------------------------------------------- commit/reveal

    /// @notice `horizon` must equal the one inside `hash`, otherwise the prediction can never be revealed.
    function commit(bytes32 hash, uint32 horizon) external onlyAgent returns (uint256 id) {
        if (hash == bytes32(0)) revert ZeroHash();
        // Whole hours only, so the two candles are always exactly `horizon` apart.
        if (horizon < MIN_HORIZON || horizon > MAX_HORIZON || horizon % CANDLE_INTERVAL != 0) revert InvalidHorizon();
        if (hashUsed[hash]) revert HashAlreadyCommitted();
        hashUsed[hash] = true;

        id = commitCount++;
        Prediction storage p = _predictions[id];
        p.hash = hash;
        p.committedAt = uint64(block.timestamp);
        p.minMoveBps = minMoveBps;
        p.horizon = horizon;
        emit Committed(id, hash, uint64(block.timestamp), horizon);
    }

    function reveal(uint256 id, string calldata text, uint8 direction, bytes32 salt, uint64 startPrice, uint64 endPrice)
        external
        onlyAgent
    {
        Prediction storage p = _predictions[id];
        if (p.committedAt == 0) revert UnknownPrediction();
        if (p.revealed) revert AlreadyRevealed();
        uint32 horizon = p.horizon;
        if (computeHash(text, asset, direction, horizon, salt) != p.hash) revert HashMismatch();
        if (direction != UP && direction != DOWN) revert InvalidDirection();
        if (startPrice == 0 || endPrice == 0) revert InvalidPrice();

        (uint64 startAt, uint64 endAt) = candleTimes(p.committedAt, horizon);
        if (block.timestamp < endAt) revert NotMatured();
        if (block.timestamp > uint256(endAt) + REVEAL_WINDOW) revert RevealExpired();

        int256 start = int256(uint256(startPrice));
        int256 ret = ((int256(uint256(endPrice)) - start) * 10_000) / start;
        int256 minMove = int256(uint256(p.minMoveBps));
        // Direction comes from the prices themselves: `ret` truncates moves below 1 bps to zero.
        bool won =
            direction == UP ? (endPrice > startPrice && ret >= minMove) : (endPrice < startPrice && -ret >= minMove);

        p.revealed = true;
        p.won = won;
        p.direction = direction;
        p.startPrice = startPrice;
        p.endPrice = endPrice;
        p.returnBps = ret;

        revealCount++;
        if (won) winCount++;
        sumReturnBps += direction == UP ? ret : -ret;

        emit Revealed(
            id, text, asset, direction, horizon, salt, startAt, endAt, startPrice, endPrice, ret, p.minMoveBps, won
        );
    }

    // ------------------------------------------------------------------ views

    /// @notice Open times of the two candles that price a prediction: the first hour boundary strictly after the commit,
    ///         and the first hour boundary strictly after commit + horizon.
    function candleTimes(uint64 committedAt, uint32 horizon) public pure returns (uint64 startAt, uint64 endAt) {
        startAt = _nextCandle(committedAt);
        endAt = _nextCandle(committedAt + horizon);
    }

    function computeHash(string calldata text, address asset_, uint8 direction, uint32 horizon, bytes32 salt)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(text, asset_, direction, horizon, salt));
    }

    function getPrediction(uint256 id) external view returns (Prediction memory) {
        if (_predictions[id].committedAt == 0) revert UnknownPrediction();
        return _predictions[id];
    }

    function _nextCandle(uint64 time) private pure returns (uint64) {
        return (time / CANDLE_INTERVAL + 1) * CANDLE_INTERVAL;
    }
}
