// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ITRC20} from "@openzeppelin/tron-contracts/token/TRC20/ITRC20.sol";
import {SafeTRC20} from "@openzeppelin/tron-contracts/token/TRC20/utils/SafeTRC20.sol";
import {Ownable} from "@openzeppelin/tron-contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/tron-contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/tron-contracts/utils/ReentrancyGuard.sol";

/// @title RayanUsdtEscrow
/// @notice Holds exact TRC20 USDT per order, then pays seller net and platform fee,
///         or refunds the buyer after an authorized dispute decision.
/// @dev This contract is deliberately non-upgradeable and has no owner withdrawal path.
///      USDT-TRON's transfer() returns false even when successful, so all outbound
///      transfers MUST use SafeTRC20.safeTransferChecked.
contract RayanUsdtEscrow is Ownable2Step, ReentrancyGuard {
    using SafeTRC20 for ITRC20;

    uint16 public constant MAX_PLATFORM_FEE_BPS = 10_000;
    uint64 public constant REVIEW_PERIOD = 6 hours;

    enum Status { None, Funded, Disputed, Released, Refunded, PartiallyResolved }

    struct Escrow {
        address buyer;
        address seller;
        address feeRecipient;
        uint128 amount;
        uint64 fundedAt;
        uint64 reviewEndsAt;
        uint16 feeBps;
        Status status;
    }

    ITRC20 public immutable usdt;
    address public arbitrator;
    address public pendingArbitrator;
    address public treasury;
    address public pendingTreasury;
    uint256 public nextEscrowId = 1;
    mapping(bytes32 => uint256) public escrowIdByOrderKey;
    mapping(uint256 => Escrow) public escrows;
    mapping(address => uint16) public sellerFeeBps;
    mapping(address => bool) public sellerEnabled;

    error InvalidAddress();
    error InvalidAmount();
    error InvalidFee();
    error SellerNotEnabled();
    error InvalidEvidenceHash();
    error InvalidOrderKey();
    error OrderAlreadyEscrowed();
    error EscrowNotFound();
    error InvalidEscrowState();
    error ReviewPeriodActive();
    error ReviewPeriodExpired();
    error UnauthorizedArbitrator();
    error InvalidResolution();
    error UnexpectedTokenAmount();

    event EscrowFunded(uint256 indexed escrowId, bytes32 indexed orderKey, address indexed buyer, address seller, uint256 amount, uint64 reviewEndsAt, uint16 feeBps, address feeRecipient);
    event DisputeOpened(uint256 indexed escrowId, address indexed buyer, bytes32 evidenceHash);
    event EscrowReleased(uint256 indexed escrowId, uint256 grossSellerAmount, uint256 sellerNetAmount, uint256 platformFee);
    event EscrowRefunded(uint256 indexed escrowId, uint256 buyerRefund);
    event DisputeResolved(uint256 indexed escrowId, uint256 sellerGrossAmount, uint256 buyerRefund, uint256 sellerNetAmount, uint256 platformFee);
    event ArbitratorProposed(address indexed currentArbitrator, address indexed proposedArbitrator);
    event ArbitratorAccepted(address indexed previousArbitrator, address indexed newArbitrator);
    event TreasuryProposed(address indexed currentTreasury, address indexed proposedTreasury);
    event TreasuryAccepted(address indexed previousTreasury, address indexed newTreasury);
    event SellerTermsUpdated(address indexed seller, bool enabled, uint16 feeBps);

    modifier onlyArbitrator() {
        if (msg.sender != arbitrator) revert UnauthorizedArbitrator();
        _;
    }

    constructor(ITRC20 usdtToken, address initialOwner, address initialArbitrator, address initialTreasury)
        Ownable(initialOwner)
    {
        if (address(usdtToken) == address(0) || initialOwner == address(0) || initialArbitrator == address(0) || initialTreasury == address(0)) revert InvalidAddress();
        usdt = usdtToken;
        arbitrator = initialArbitrator;
        treasury = initialTreasury;
    }

    /// @notice Buyer funds a unique order escrow. Amount is in USDT base units (6 decimals).
    function createEscrow(bytes32 orderKey, address seller, uint128 amount)
        external nonReentrant returns (uint256 escrowId)
    {
        if (orderKey == bytes32(0)) revert InvalidOrderKey();
        if (seller == address(0) || seller == msg.sender || seller == address(this)) revert InvalidAddress();
        if (amount == 0) revert InvalidAmount();
        if (!sellerEnabled[seller]) revert SellerNotEnabled();
        uint16 feeBps = sellerFeeBps[seller];
        if (escrowIdByOrderKey[orderKey] != 0) revert OrderAlreadyEscrowed();

        uint256 beforeBalance = usdt.balanceOf(address(this));
        usdt.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = usdt.balanceOf(address(this)) - beforeBalance;
        if (received != amount) revert UnexpectedTokenAmount();

        escrowId = nextEscrowId++;
        uint64 fundedAt = uint64(block.timestamp);
        uint64 reviewEndsAt = fundedAt + uint64(REVIEW_PERIOD);
        escrowIdByOrderKey[orderKey] = escrowId;
        escrows[escrowId] = Escrow({
            buyer: msg.sender,
            seller: seller,
            feeRecipient: treasury,
            amount: amount,
            fundedAt: fundedAt,
            reviewEndsAt: reviewEndsAt,
            feeBps: feeBps,
            status: Status.Funded
        });
        emit EscrowFunded(escrowId, orderKey, msg.sender, seller, amount, reviewEndsAt, feeBps, treasury);
    }

    /// @notice Buyer accepts delivery and releases funds before the six-hour timeout.
    function confirmDelivery(uint256 escrowId) external nonReentrant {
        Escrow storage item = _fundedEscrow(escrowId);
        if (msg.sender != item.buyer) revert InvalidAddress();
        _release(escrowId, item);
    }

    /// @notice Anyone may finalize after the review window if no dispute was opened.
    function releaseAfterReview(uint256 escrowId) external nonReentrant {
        Escrow storage item = _fundedEscrow(escrowId);
        if (block.timestamp < item.reviewEndsAt) revert ReviewPeriodActive();
        _release(escrowId, item);
    }

    /// @notice Buyer freezes the escrow by opening a dispute before the review deadline.
    /// @param evidenceHash Hash of evidence stored off-chain; never put private evidence on-chain.
    function openDispute(uint256 escrowId, bytes32 evidenceHash) external {
        Escrow storage item = _fundedEscrow(escrowId);
        if (msg.sender != item.buyer) revert InvalidAddress();
        if (block.timestamp > item.reviewEndsAt) revert ReviewPeriodExpired();
        if (evidenceHash == bytes32(0)) revert InvalidEvidenceHash();
        item.status = Status.Disputed;
        emit DisputeOpened(escrowId, msg.sender, evidenceHash);
    }

    /// @notice Arbitrator resolves a dispute. Fee is charged only on the seller's gross award.
    function resolveDispute(uint256 escrowId, uint128 sellerGrossAmount, uint128 buyerRefund)
        external onlyArbitrator nonReentrant
    {
        Escrow storage item = escrows[escrowId];
        if (item.status != Status.Disputed) revert InvalidEscrowState();
        if (uint256(sellerGrossAmount) + uint256(buyerRefund) != item.amount) revert InvalidResolution();

        item.status = sellerGrossAmount == 0 ? Status.Refunded : (buyerRefund == 0 ? Status.Released : Status.PartiallyResolved);
        uint256 fee = uint256(sellerGrossAmount) * item.feeBps / 10_000;
        uint256 sellerNet = uint256(sellerGrossAmount) - fee;
        if (buyerRefund > 0) usdt.safeTransferChecked(item.buyer, buyerRefund);
        if (sellerNet > 0) usdt.safeTransferChecked(item.seller, sellerNet);
        if (fee > 0) usdt.safeTransferChecked(item.feeRecipient, fee);

        emit DisputeResolved(escrowId, sellerGrossAmount, buyerRefund, sellerNet, fee);
        if (sellerGrossAmount == 0) emit EscrowRefunded(escrowId, buyerRefund);
        else if (buyerRefund == 0) emit EscrowReleased(escrowId, sellerGrossAmount, sellerNet, fee);
    }

    function setSellerTerms(address seller, bool enabled, uint16 feeBps) external onlyOwner {
        if (seller == address(0) || seller == address(this)) revert InvalidAddress();
        if (feeBps > MAX_PLATFORM_FEE_BPS) revert InvalidFee();
        sellerEnabled[seller] = enabled;
        sellerFeeBps[seller] = feeBps;
        emit SellerTermsUpdated(seller, enabled, feeBps);
    }

    function proposeArbitrator(address proposed) external onlyOwner {
        if (proposed == address(0) || proposed == arbitrator) revert InvalidAddress();
        pendingArbitrator = proposed;
        emit ArbitratorProposed(arbitrator, proposed);
    }

    function acceptArbitrator() external {
        if (msg.sender != pendingArbitrator || msg.sender == address(0)) revert UnauthorizedArbitrator();
        address previous = arbitrator;
        arbitrator = msg.sender;
        pendingArbitrator = address(0);
        emit ArbitratorAccepted(previous, msg.sender);
    }

    function proposeTreasury(address proposed) external onlyOwner {
        if (proposed == address(0) || proposed == treasury) revert InvalidAddress();
        pendingTreasury = proposed;
        emit TreasuryProposed(treasury, proposed);
    }

    function acceptTreasury() external {
        if (msg.sender != pendingTreasury || msg.sender == address(0)) revert InvalidAddress();
        address previous = treasury;
        treasury = msg.sender;
        pendingTreasury = address(0);
        emit TreasuryAccepted(previous, msg.sender);
    }

    function _fundedEscrow(uint256 escrowId) private view returns (Escrow storage item) {
        item = escrows[escrowId];
        if (item.status != Status.Funded) revert InvalidEscrowState();
    }

    function _release(uint256 escrowId, Escrow storage item) private {
        item.status = Status.Released;
        uint256 fee = uint256(item.amount) * item.feeBps / 10_000;
        uint256 sellerNet = uint256(item.amount) - fee;
        if (sellerNet > 0) usdt.safeTransferChecked(item.seller, sellerNet);
        if (fee > 0) usdt.safeTransferChecked(item.feeRecipient, fee);
        emit EscrowReleased(escrowId, item.amount, sellerNet, fee);
    }
}
