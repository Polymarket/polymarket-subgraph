import { Address, BigInt, Bytes, ethereum } from '@graphprotocol/graph-ts';
import {
  afterEach,
  assert,
  clearStore,
  describe,
  newMockEvent,
  test,
} from 'matchstick-as/assembly/index';

import { COLLATERAL_SCALE, USDC } from '../common/constants';
import { handleOrderFilled } from '../pnl-subgraph/src/ExchangeMapping';
import {
  handlePayoutRedemption,
  handlePositionSplit,
  handlePositionsMerge,
} from '../pnl-subgraph/src/ConditionalTokensMapping';
import { handlePositionsConverted } from '../pnl-subgraph/src/NegRiskAdapterMapping';
import { Condition, NegRiskEvent } from '../pnl-subgraph/src/types/schema';
import { OrderFilled } from '../pnl-subgraph/src/types/Exchange/Exchange';
import {
  PayoutRedemption,
  PositionSplit,
  PositionsMerge,
} from '../pnl-subgraph/src/types/ConditionalTokens/ConditionalTokens';
import { PositionsConverted } from '../pnl-subgraph/src/types/NegRiskAdapter/NegRiskAdapter';
import { getNegRiskPositionId } from '../common';
import { loadOrCreateUserPosition } from '../pnl-subgraph/src/utils/loadOrCreateUserPosition';
import { updateUserPositionWithBuy } from '../pnl-subgraph/src/utils/updateUserPositionWithBuy';
import { updateUserPositionWithSell } from '../pnl-subgraph/src/utils/updateUserPositionWithSell';

const WALLET = Address.fromString('0x1111111111111111111111111111111111111111');
const EXCHANGE_ADDRESS = Address.fromString(
  '0x2222222222222222222222222222222222222222',
);
const CONDITION = Bytes.fromHexString(
  '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
);
const PARENT = Bytes.fromHexString(
  '0x0000000000000000000000000000000000000000000000000000000000000000',
);
const YES = BigInt.fromI32(11);
const NO = BigInt.fromI32(12);

function uint(name: string, n: BigInt): ethereum.EventParam {
  return new ethereum.EventParam(name, ethereum.Value.fromUnsignedBigInt(n));
}

function bytes(name: string, value: Bytes): ethereum.EventParam {
  return new ethereum.EventParam(name, ethereum.Value.fromFixedBytes(value));
}

function actor(name: string, address: Address): ethereum.EventParam {
  return new ethereum.EventParam(name, ethereum.Value.fromAddress(address));
}

function shares(n: i32): BigInt {
  return BigInt.fromI32(n).times(COLLATERAL_SCALE);
}

function fill(
  buy: boolean,
  token: BigInt,
  quantity: BigInt,
  quote: BigInt,
  fee: BigInt = BigInt.zero(),
): OrderFilled {
  const event = changetype<OrderFilled>(newMockEvent());
  event.parameters = [
    bytes('orderHash', CONDITION),
    actor('maker', WALLET),
    actor('taker', EXCHANGE_ADDRESS),
    uint('makerAssetId', buy ? BigInt.zero() : token),
    uint('takerAssetId', buy ? token : BigInt.zero()),
    uint('makerAmountFilled', buy ? quote : quantity),
    uint('takerAmountFilled', buy ? quantity : quote),
    uint('fee', fee),
  ];
  return event;
}

function splitOrMerge(quantity: BigInt): ethereum.EventParam[] {
  return [
    actor('stakeholder', WALLET),
    actor('collateralToken', USDC),
    bytes('parentCollectionId', PARENT),
    bytes('conditionId', CONDITION),
    new ethereum.EventParam(
      'partition',
      ethereum.Value.fromUnsignedBigIntArray([
        BigInt.fromI32(1),
        BigInt.fromI32(2),
      ]),
    ),
    uint('amount', quantity),
  ];
}

function redemption(outcomeIndexSet: i32): PayoutRedemption {
  const event = changetype<PayoutRedemption>(newMockEvent());
  event.parameters = [
    actor('redeemer', WALLET),
    actor('collateralToken', USDC),
    bytes('parentCollectionId', PARENT),
    bytes('conditionId', CONDITION),
    new ethereum.EventParam(
      'indexSets',
      ethereum.Value.fromUnsignedBigIntArray([BigInt.fromI32(outcomeIndexSet)]),
    ),
    uint('payout', BigInt.fromI32(1)),
  ];
  return event;
}

function field(token: BigInt, name: string, expected: string): void {
  const position = loadOrCreateUserPosition(WALLET, token);
  assert.fieldEquals('UserPosition', position.id, name, expected);
}

describe('scaled position accounting', () => {
  afterEach(() => clearStore());

  test('preserves quote collateral for many buys and clears the basis on a flat close', () => {
    handleOrderFilled(fill(true, YES, shares(1000000), shares(1000000)));
    for (let i = 0; i < 20; i++) {
      handleOrderFilled(fill(true, YES, shares(1), BigInt.fromI32(750000)));
    }

    field(YES, 'amount', '1000020000000');
    field(YES, 'avgPrice', '999995');
    field(YES, 'costBasisScaled', '1000015000000000000');
    handleOrderFilled(fill(false, YES, shares(1000020), shares(1000020)));
    field(YES, 'amount', '0');
    field(YES, 'costBasisScaled', '0');
    field(YES, 'realizedPnl', '5000000');
    field(YES, 'totalBought', '1000020000000');
    field(YES, 'avgPrice', '999995');

    handleOrderFilled(fill(true, YES, BigInt.fromI32(3), BigInt.fromI32(2)));
    field(YES, 'avgPrice', '666666');
    field(YES, 'costBasisScaled', '2000000');
  });

  test('keeps the legacy gross OrderFilled fee convention', () => {
    const qty = BigInt.fromI32(3);
    const fee = BigInt.fromI32(1);
    handleOrderFilled(fill(true, YES, qty, BigInt.fromI32(2), fee));
    handleOrderFilled(fill(false, YES, qty, BigInt.fromI32(3), fee));
    field(YES, 'amount', '0');
    field(YES, 'realizedPnl', '1');
  });

  test('keeps signed residuals across partial disposals and clips untracked inventory', () => {
    handleOrderFilled(fill(true, YES, BigInt.fromI32(3), BigInt.fromI32(2)));
    handleOrderFilled(fill(false, YES, BigInt.fromI32(1), BigInt.zero()));
    field(YES, 'costBasisScaled', '1333334');
    field(YES, 'realizedPnlScaled', '-666666');
    field(YES, 'realizedPnl', '0');

    handleOrderFilled(fill(false, YES, BigInt.fromI32(4), BigInt.fromI32(2)));
    field(YES, 'amount', '0');
    field(YES, 'costBasisScaled', '0');
    field(YES, 'realizedPnlScaled', '-1000000');
    field(YES, 'realizedPnl', '-1');
  });

  test('same-position split, fill, merge, sale and indexed redemptions conserve cash', () => {
    const condition = new Condition(CONDITION.toHexString());
    condition.positionIds = [YES, NO];
    condition.payoutNumerators = [BigInt.fromI32(1), BigInt.fromI32(2)];
    condition.payoutDenominator = BigInt.fromI32(3);
    condition.save();

    const split = changetype<PositionSplit>(newMockEvent());
    split.parameters = splitOrMerge(BigInt.fromI32(3));
    handlePositionSplit(split);
    field(YES, 'costBasisScaled', '1500000');
    field(NO, 'costBasisScaled', '1500000');

    handleOrderFilled(fill(true, YES, BigInt.fromI32(2), BigInt.fromI32(1)));
    const merge = changetype<PositionsMerge>(newMockEvent());
    merge.parameters = splitOrMerge(BigInt.fromI32(1));
    handlePositionsMerge(merge);
    handleOrderFilled(fill(false, YES, BigInt.fromI32(1), BigInt.fromI32(1)));
    field(YES, 'realizedPnlScaled', '500000');

    handlePayoutRedemption(redemption(1));
    field(YES, 'amount', '0');
    field(NO, 'amount', '2');
    field(YES, 'realizedPnlScaled', '0');

    handlePayoutRedemption(redemption(2));
    field(NO, 'amount', '0');
    field(NO, 'realizedPnlScaled', '0');
  });

  test('carries a signed conversion cost and assigns the entire division remainder', () => {
    const negRisk = new NegRiskEvent(CONDITION.toHexString());
    negRisk.questionCount = 4;
    negRisk.save();

    const firstNo = getNegRiskPositionId(CONDITION, 0, 1);
    const secondNo = getNegRiskPositionId(CONDITION, 1, 1);
    const firstYes = getNegRiskPositionId(CONDITION, 2, 0);
    const secondYes = getNegRiskPositionId(CONDITION, 3, 0);
    updateUserPositionWithBuy(
      WALLET,
      firstNo,
      BigInt.fromI32(999999),
      BigInt.fromI32(3),
    );
    updateUserPositionWithBuy(
      WALLET,
      secondNo,
      BigInt.fromI32(1000000),
      BigInt.fromI32(3),
    );

    const conversion = changetype<PositionsConverted>(newMockEvent());
    conversion.parameters = [
      actor('stakeholder', WALLET),
      bytes('marketId', CONDITION),
      uint('indexSet', BigInt.fromI32(3)),
      uint('amount', BigInt.fromI32(3)),
    ];
    handlePositionsConverted(conversion);
    field(firstNo, 'amount', '0');
    field(secondNo, 'amount', '0');
    field(firstYes, 'costBasisScaled', '-500000');
    field(secondYes, 'costBasisScaled', '-500001');

    updateUserPositionWithSell(
      WALLET,
      secondYes,
      BigInt.zero(),
      BigInt.fromI32(3),
    );
    field(secondYes, 'costBasisScaled', '0');
    field(secondYes, 'realizedPnlScaled', '500001');
  });

  test('uses the last displayed price to impute entirely untracked conversion input', () => {
    const negRisk = new NegRiskEvent(CONDITION.toHexString());
    negRisk.questionCount = 2;
    negRisk.save();

    const inputNo = getNegRiskPositionId(CONDITION, 0, 1);
    const outputYes = getNegRiskPositionId(CONDITION, 1, 0);
    const quantity = BigInt.fromI32(2);
    updateUserPositionWithBuy(WALLET, inputNo, COLLATERAL_SCALE, quantity);
    updateUserPositionWithSell(WALLET, inputNo, COLLATERAL_SCALE, quantity);
    field(inputNo, 'amount', '0');
    field(inputNo, 'costBasisScaled', '0');
    field(inputNo, 'avgPrice', '500000');

    const conversion = changetype<PositionsConverted>(newMockEvent());
    conversion.parameters = [
      actor('stakeholder', WALLET),
      bytes('marketId', CONDITION),
      uint('indexSet', BigInt.fromI32(1)),
      uint('amount', BigInt.fromI32(3)),
    ];
    handlePositionsConverted(conversion);
    field(inputNo, 'amount', '0');
    field(inputNo, 'avgPrice', '500000');
    field(outputYes, 'costBasisScaled', '1500000');
  });

  test('seeds a legacy row from its existing rounded public values', () => {
    const position = loadOrCreateUserPosition(WALLET, YES);
    position.amount = BigInt.fromI32(8);
    position.avgPrice = BigInt.fromI32(500000);
    position.realizedPnl = BigInt.fromI32(2);
    position.costBasisScaled = null;
    position.realizedPnlScaled = null;
    position.save();

    handleOrderFilled(fill(false, YES, BigInt.fromI32(4), BigInt.fromI32(3)));
    field(YES, 'costBasisScaled', '2000000');
    field(YES, 'realizedPnlScaled', '3000000');
    field(YES, 'realizedPnl', '3');
  });
});
