const { expect } = require('chai');
const { ethers } = require('hardhat');

const usdt = (value) => ethers.parseUnits(value, 6);
const orderKey = (value) => ethers.keccak256(ethers.toUtf8Bytes(value));

async function deployFixture() {
  const [owner, arbitrator, treasury, buyer, seller, outsider] = await ethers.getSigners();
  const token = await ethers.deployContract('MockUSDT');
  const escrow = await ethers.deployContract('RayanUsdtEscrow', [
    await token.getAddress(), owner.address, arbitrator.address, treasury.address,
  ]);
  await token.mint(buyer.address, usdt('1000'));
  await token.connect(buyer).approve(await escrow.getAddress(), ethers.MaxUint256);
  await escrow.connect(owner).setSellerTerms(seller.address, true, 1000);
  return { owner, arbitrator, treasury, buyer, seller, outsider, token, escrow };
}

describe('RayanUsdtEscrow (TRON TRC20)', function () {
  it('escrows exact 6-decimal USDT and pays seller net plus platform revenue', async function () {
    const { treasury, buyer, seller, token, escrow } = await deployFixture();
    const amount = usdt('100');
    const fee = amount * 1000n / 10000n;
    await expect(escrow.connect(buyer).createEscrow(orderKey('RDM-1'), seller.address, amount))
      .to.emit(escrow, 'EscrowFunded');
    expect(await token.balanceOf(await escrow.getAddress())).to.equal(amount);
    await escrow.connect(buyer).confirmDelivery(1);
    expect(await token.balanceOf(seller.address)).to.equal(amount - fee);
    expect(await token.balanceOf(treasury.address)).to.equal(fee);
    expect((await escrow.escrows(1)).status).to.equal(3n);
  });

  it('does not let a non-buyer confirm delivery', async function () {
    const { buyer, seller, outsider, escrow } = await deployFixture();
    await escrow.connect(buyer).createEscrow(orderKey('RDM-2'), seller.address, usdt('10'));
    await expect(escrow.connect(outsider).confirmDelivery(1)).to.be.revertedWithCustomError(escrow, 'InvalidAddress');
  });

  it('blocks release during the review window and allows release after six hours', async function () {
    const { buyer, seller, outsider, escrow } = await deployFixture();
    await escrow.connect(buyer).createEscrow(orderKey('RDM-3'), seller.address, usdt('10'));
    await expect(escrow.connect(outsider).releaseAfterReview(1)).to.be.revertedWithCustomError(escrow, 'ReviewPeriodActive');
    await ethers.provider.send('evm_increaseTime', [6 * 60 * 60 + 1]);
    await ethers.provider.send('evm_mine', []);
    await escrow.connect(outsider).releaseAfterReview(1);
    expect(await escrow.escrows(1).then(x => x.status)).to.equal(3n);
  });

  it('freezes a disputed escrow and refunds the buyer after arbitrator resolution', async function () {
    const { arbitrator, treasury, buyer, seller, token, escrow } = await deployFixture();
    const amount = usdt('50');
    await escrow.connect(buyer).createEscrow(orderKey('RDM-4'), seller.address, amount);
    await escrow.connect(buyer).openDispute(1, orderKey('evidence-private-offchain'));
    await expect(escrow.connect(seller).releaseAfterReview(1)).to.be.revertedWithCustomError(escrow, 'InvalidEscrowState');
    await expect(escrow.connect(arbitrator).resolveDispute(1, 0, amount)).to.emit(escrow, 'EscrowRefunded');
    expect(await token.balanceOf(buyer.address)).to.equal(usdt('1000'));
    expect(await token.balanceOf(seller.address)).to.equal(0n);
    expect(await token.balanceOf(treasury.address)).to.equal(0n);
  });

  it('supports partial dispute resolution and charges the platform fee only on seller award', async function () {
    const { arbitrator, treasury, buyer, seller, token, escrow } = await deployFixture();
    const amount = usdt('100');
    const sellerGross = usdt('60');
    const refund = usdt('40');
    const fee = sellerGross * 500n / 10000n;
    await escrow.connect((await ethers.getSigners())[0]).setSellerTerms(seller.address, true, 500);
    await escrow.connect(buyer).createEscrow(orderKey('RDM-5'), seller.address, amount);
    await escrow.connect(buyer).openDispute(1, orderKey('evidence-hash'));
    await escrow.connect(arbitrator).resolveDispute(1, sellerGross, refund);
    expect(await token.balanceOf(seller.address)).to.equal(sellerGross - fee);
    expect(await token.balanceOf(treasury.address)).to.equal(fee);
    expect(await token.balanceOf(buyer.address)).to.equal(usdt('940'));
  });

  it('rejects duplicate order keys and fee above the hard cap', async function () {
    const { buyer, seller, escrow } = await deployFixture();
    await expect(escrow.connect((await ethers.getSigners())[0]).setSellerTerms(seller.address, true, 10001))
      .to.be.revertedWithCustomError(escrow, 'InvalidFee');
    await escrow.connect(buyer).createEscrow(orderKey('RDM-6'), seller.address, usdt('1'));
    await expect(escrow.connect(buyer).createEscrow(orderKey('RDM-6'), seller.address, usdt('1')))
      .to.be.revertedWithCustomError(escrow, 'OrderAlreadyEscrowed');
  });

  it('requires the arbitrator to decide disputes', async function () {
    const { buyer, seller, outsider, escrow } = await deployFixture();
    await escrow.connect(buyer).createEscrow(orderKey('RDM-7'), seller.address, usdt('10'));
    await escrow.connect(buyer).openDispute(1, orderKey('evidence-hash'));
    await expect(escrow.connect(outsider).resolveDispute(1, 0, usdt('10')))
      .to.be.revertedWithCustomError(escrow, 'UnauthorizedArbitrator');
  });
});
