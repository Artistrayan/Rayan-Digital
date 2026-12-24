const hre = require('hardhat');
const { ethers } = require('hardhat');

async function main() {
  const network = hre.network.name;
  if (network !== 'nile') throw new Error('Deployment is restricted to Nile testnet. Mainnet deployment is intentionally disabled.');
  if (!process.env.TRON_TESTNET_KEY) throw new Error('TRON_TESTNET_KEY must be supplied through the local environment; never commit it.');

  const tokenAddress = process.env.TRON_TEST_USDT_CONTRACT;
  const ownerAddress = process.env.TRON_ESCROW_OWNER;
  const arbitratorAddress = process.env.TRON_ESCROW_ARBITRATOR;
  const treasuryAddress = process.env.PLATFORM_USDT_REVENUE_WALLET;
  for (const [name, value] of Object.entries({ tokenAddress, ownerAddress, arbitratorAddress, treasuryAddress })) {
    if (!value) throw new Error(`${name} is required for Nile deployment.`);
  }

  const factory = await ethers.getContractFactory('RayanUsdtEscrow');
  const contract = await factory.deploy(tokenAddress, ownerAddress, arbitratorAddress, treasuryAddress);
  await contract.waitForDeployment();
  const address = await contract.getAddress();
  console.log(JSON.stringify({ network, contractAddress: address, usdtToken: tokenAddress, owner: ownerAddress, arbitrator: arbitratorAddress, treasury: treasuryAddress }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
