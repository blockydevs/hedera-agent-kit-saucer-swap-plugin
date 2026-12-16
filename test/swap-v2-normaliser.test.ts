import { describe, expect, it, vi } from 'vitest';
import { ethers } from 'ethers';
import { Client, ContractId, LedgerId } from '@hiero-ledger/sdk';
import { AccountResolver } from '@hashgraph/hedera-agent-kit';
import SaucerSwapV2ParameterNormaliser from '../src/saucer-swap-v2-parameter-normaliser';
import { SaucerSwapTokenRegistry } from '../src/service/token-registry-service';
import { SaucerSwapV2ConfigService } from '../src/service/saucer-swap-v2-config-service';
import { SaucerSwapV2QueryService } from '../src/service/saucer-swap-v2-query-service.interface';
import { SaucerSwapV2CompactPool } from '../src/service/saucer-swap-rest-pools-service.interface';
import SwapRouterAbi from '../src/abi/SwapRouter.json';

const WHBAR_TOKEN_ID = '0.0.15058';
const USDC_TOKEN_ID = '0.0.5449';

const POOLS: SaucerSwapV2CompactPool[] = [
  {
    id: 1,
    contractId: '0.0.900001',
    tokenA: {
      id: WHBAR_TOKEN_ID,
      name: 'WHBAR [new]',
      symbol: 'HBAR',
      decimals: 8,
      priceUsd: 0.07,
      icon: '',
      price: '0',
      dueDiligenceComplete: true,
      isFeeOnTransferToken: false,
    },
    tokenB: {
      id: USDC_TOKEN_ID,
      name: 'USD Coin',
      symbol: 'USDC',
      decimals: 6,
      priceUsd: 1,
      icon: '',
      price: '0',
      dueDiligenceComplete: true,
      isFeeOnTransferToken: false,
    },
    amountA: '1000000000000',
    amountB: '300000000',
    fee: 3000,
    sqrtRatioX96: '0',
    tickCurrent: 0,
    liquidity: '0',
  },
];

const routerInterface = new ethers.Interface(SwapRouterAbi);

const makeFixture = (quotedAmountOut: bigint) => {
  const client = Client.forTestnet();
  client.setOperator('0.0.12345', '302e020100300506032b657004220420' + '11'.repeat(32));

  const config = new SaucerSwapV2ConfigService(LedgerId.TESTNET);
  const queryService: SaucerSwapV2QueryService = {
    getSwapQuote: vi.fn().mockResolvedValue(quotedAmountOut),
  };
  const mirrorNode = {} as any;

  vi.spyOn(AccountResolver, 'resolveAccount').mockReturnValue('0.0.12345');
  vi.spyOn(AccountResolver, 'getHederaEVMAddress').mockResolvedValue(
    '0x0000000000000000000000000000000000003039',
  );

  return { client, config, queryService, mirrorNode };
};

describe('SaucerSwapV2ParameterNormaliser.normaliseSwapV2Params slippage protection', () => {
  it('enforces default 50 bps (0.5%) slippage on exactInput', async () => {
    const registry = await SaucerSwapTokenRegistry.load(
      { getAllPoolsCompact: async () => POOLS },
      WHBAR_TOKEN_ID,
    );
    const { client, config, queryService, mirrorNode } = makeFixture(10_000_000n);

    const result = await SaucerSwapV2ParameterNormaliser.normaliseSwapV2Params(
      { tokenIn: 'HBAR', tokenOut: 'USDC', amountIn: 100 },
      {},
      config,
      registry,
      mirrorNode,
      client,
      queryService,
    );

    expect(result.resolved.quotedAmountOutBase).toBe(10_000_000n);
    expect(result.resolved.slippageToleranceBps).toBe(50);
    expect(result.resolved.amountOutMinimumBase).toBe(9_950_000n);

    const decodedMulticall = routerInterface.decodeFunctionData(
      'multicall',
      result.contractParams.functionParameters,
    );
    const calls: string[] = decodedMulticall[0];
    const decodedExactInput = routerInterface.decodeFunctionData('exactInput', calls[0]);
    expect(decodedExactInput[0].amountOutMinimum).toBe(9_950_000n);
  });

  it('honours custom slippageToleranceBps and passes amountOutMinimum to unwrapWHBAR', async () => {
    const registry = await SaucerSwapTokenRegistry.load(
      { getAllPoolsCompact: async () => POOLS },
      WHBAR_TOKEN_ID,
    );
    const { client, config, queryService, mirrorNode } = makeFixture(100_000_000_000n);

    const result = await SaucerSwapV2ParameterNormaliser.normaliseSwapV2Params(
      { tokenIn: 'USDC', tokenOut: 'HBAR', amountIn: 10, slippageToleranceBps: 100 },
      {},
      config,
      registry,
      mirrorNode,
      client,
      queryService,
    );

    expect(result.resolved.slippageToleranceBps).toBe(100);
    expect(result.resolved.amountOutMinimumBase).toBe(99_000_000_000n);

    const decodedMulticall = routerInterface.decodeFunctionData(
      'multicall',
      result.contractParams.functionParameters,
    );
    const calls: string[] = decodedMulticall[0];
    const decodedExactInput = routerInterface.decodeFunctionData('exactInput', calls[0]);
    const decodedUnwrap = routerInterface.decodeFunctionData('unwrapWHBAR', calls[1]);

    expect(decodedExactInput[0].amountOutMinimum).toBe(99_000_000_000n);
    expect(decodedUnwrap[0]).toBe(99_000_000_000n);
    expect(result.contractParams.contractId).toBe(
      ContractId.fromString(config.getSwapRouterContractId().toString()).toString(),
    );
  });

  it('rejects out-of-range slippageToleranceBps', async () => {
    const registry = await SaucerSwapTokenRegistry.load(
      { getAllPoolsCompact: async () => POOLS },
      WHBAR_TOKEN_ID,
    );
    const { client, config, queryService, mirrorNode } = makeFixture(10_000_000n);

    await expect(
      SaucerSwapV2ParameterNormaliser.normaliseSwapV2Params(
        { tokenIn: 'HBAR', tokenOut: 'USDC', amountIn: 100, slippageToleranceBps: 6000 },
        {},
        config,
        registry,
        mirrorNode,
        client,
        queryService,
      ),
    ).rejects.toThrow(/Invalid parameters/);
  });
});
