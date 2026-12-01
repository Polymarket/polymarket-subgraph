import { Address, BigInt, ethereum } from '@graphprotocol/graph-ts';
import {
  afterEach,
  assert,
  clearStore,
  describe,
  newMockEvent,
  test,
} from 'matchstick-as/assembly/index';
import { COLLATERAL_SCALE } from '../common/constants';
import {
  handleBuy,
  handleSell,
  handleFundingRemoved,
} from '../pnl-subgraph/src/FixedProductMarketMakerMapping';
import { Condition, FPMM } from '../pnl-subgraph/src/types/schema';
import {
  FPMMBuy,
  FPMMSell,
  FPMMFundingRemoved,
} from '../pnl-subgraph/src/types/templates/FixedProductMarketMaker/FixedProductMarketMaker';
import { loadOrCreateUserPosition } from '../pnl-subgraph/src/utils/loadOrCreateUserPosition';
import { updateUserPositionWithBuy } from '../pnl-subgraph/src/utils/updateUserPositionWithBuy';

const WALLET = Address.fromString('0x4444444444444444444444444444444444444444');
const YES = BigInt.fromI32(4);
const NO = BigInt.fromI32(5);
function actor(name: string): ethereum.EventParam {
  return new ethereum.EventParam(name, ethereum.Value.fromAddress(WALLET));
}
function uint(name: string, n: i32): ethereum.EventParam {
  return new ethereum.EventParam(
    name,
    ethereum.Value.fromUnsignedBigInt(BigInt.fromI32(n)),
  );
}
function field(token: BigInt, name: string, expected: string): void {
  const entry = loadOrCreateUserPosition(WALLET, token);
  assert.fieldEquals('UserPosition', entry.id, name, expected);
}
function setup(address: Address): void {
  const condition = new Condition('condition');
  condition.positionIds = [YES, NO];
  condition.payoutNumerators = [];
  condition.payoutDenominator = BigInt.zero();
  condition.save();
  const fpmm = new FPMM(address.toHexString());
  fpmm.conditionId = 'condition';
  fpmm.save();
}
describe('FPMM accounting cash integration', () => {
  afterEach(() => clearStore());
  test('uses contract collateral flows without charging the same fee twice', () => {
    const buy = changetype<FPMMBuy>(newMockEvent());
    setup(buy.address);
    buy.parameters = [
      actor('buyer'),
      uint('investmentAmount', 2),
      uint('feeAmount', 1),
      uint('outcomeIndex', 0),
      uint('outcomeTokensBought', 3),
    ];
    handleBuy(buy);
    field(YES, 'costBasisScaled', '2000000');
    const sell = changetype<FPMMSell>(newMockEvent());
    sell.parameters = [
      actor('seller'),
      uint('returnAmount', 3),
      uint('feeAmount', 1),
      uint('outcomeIndex', 0),
      uint('outcomeTokensSold', 3),
    ];
    handleSell(sell);
    field(YES, 'amount', '0');
    field(YES, 'realizedPnl', '1');
  });
  test('preserves fractional imputed token cost and signed LP proceeds', () => {
    const burn = changetype<FPMMFundingRemoved>(newMockEvent());
    setup(burn.address);
    const lp = BigInt.fromByteArray(burn.address);
    updateUserPositionWithBuy(
      WALLET,
      lp,
      COLLATERAL_SCALE.times(BigInt.fromI32(10)),
      BigInt.fromI32(10),
    );
    burn.parameters = [
      actor('funder'),
      new ethereum.EventParam(
        'amountsRemoved',
        ethereum.Value.fromUnsignedBigIntArray([
          BigInt.fromI32(2),
          BigInt.fromI32(3),
        ]),
      ),
      uint('collateralRemovedFromFeePool', 1),
      uint('sharesBurnt', 4),
    ];
    handleFundingRemoved(burn);
    field(YES, 'costBasisScaled', '1200000');
    field(NO, 'costBasisScaled', '1200000');
    field(lp, 'costBasisScaled', '6000000');
    field(lp, 'realizedPnlScaled', '-5400000');
  });
});
