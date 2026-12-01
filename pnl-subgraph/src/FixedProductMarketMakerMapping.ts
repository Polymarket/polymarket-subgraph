import { BigInt } from '@graphprotocol/graph-ts';
import {
  FPMMBuy,
  FPMMFundingAdded,
  FPMMFundingRemoved,
  FPMMSell,
} from './types/templates/FixedProductMarketMaker/FixedProductMarketMaker';
import { updateUserPositionWithBuy } from './utils/updateUserPositionWithBuy';
import { COLLATERAL_SCALE } from '../../common/constants';
import { Condition, FPMM } from './types/schema';
import { updateUserPositionWithSell } from './utils/updateUserPositionWithSell';
import { parseFundingAddedSendback } from './utils/parseFundingAddedSendback';
import { computeFpmmPrice } from './utils/computeFpmmPrice';

export function handleBuy(event: FPMMBuy): void {
  //   event FPMMBuy(
  //     address indexed buyer,
  //     uint investmentAmount,
  //     uint feeAmount,
  //     uint indexed outcomeIndex,
  //     uint outcomeTokensBought
  // );

  if (event.params.outcomeTokensBought.isZero()) {
    return;
  }

  const outcomeIndex = event.params.outcomeIndex.toI32();

  const fpmm = FPMM.load(event.address.toHexString());
  if (fpmm == null) {
    return;
  }
  const conditionId = fpmm.conditionId;

  const condition = Condition.load(conditionId);
  if (condition == null) {
    return;
  }

  const positionId = condition.positionIds[outcomeIndex];

  updateUserPositionWithBuy(
    event.params.buyer,
    positionId,
    event.params.investmentAmount.times(COLLATERAL_SCALE),
    event.params.outcomeTokensBought,
  );
}

export function handleSell(event: FPMMSell): void {
  //   event FPMMSell(
  //     address indexed seller,
  //     uint returnAmount,
  //     uint feeAmount,
  //     uint indexed outcomeIndex,
  //     uint outcomeTokensSold
  // );

  if (event.params.outcomeTokensSold.isZero()) {
    return;
  }

  const outcomeIndex = event.params.outcomeIndex.toI32();

  const fpmm = FPMM.load(event.address.toHexString());
  if (fpmm == null) {
    return;
  }
  const conditionId = fpmm.conditionId;
  const condition = Condition.load(conditionId);
  if (condition == null) {
    return;
  }

  const positionId = condition.positionIds[outcomeIndex];

  updateUserPositionWithSell(
    event.params.seller,
    positionId,
    event.params.returnAmount.times(COLLATERAL_SCALE),
    event.params.outcomeTokensSold,
  );
}

export function handleFundingAdded(event: FPMMFundingAdded): void {
  //   event FPMMFundingAdded(
  //     address indexed funder,
  //     uint[] amountsAdded,
  //     uint sharesMinted
  // );

  // 1. spend USDC
  // 2. receive conditional token (just one)
  // 3. receive LP shares

  const fpmm = FPMM.load(event.address.toHexString());

  if (fpmm == null) {
    return;
  }

  const conditionId = fpmm.conditionId;
  const condition = Condition.load(conditionId);

  // ensure the condition exists _before_ we parse the sendback
  if (condition == null) {
    return;
  }

  // if no tokens were exchanged, do nothing
  if (
    event.params.amountsAdded[0].plus(event.params.amountsAdded[1]).isZero()
  ) {
    return;
  }

  const sendbackDetails = parseFundingAddedSendback(event);
  const positionId = condition.positionIds[sendbackDetails.outcomeIndex];

  // Keep the existing market-price allocation between the returned token and LP shares.
  const tokenCost = sendbackDetails.amount.times(sendbackDetails.price);
  updateUserPositionWithBuy(
    event.params.funder,
    positionId,
    tokenCost,
    sendbackDetails.amount,
  );

  if (event.params.sharesMinted.isZero()) {
    return;
  }

  // the largest amounts added is the total USDC spent
  const totalUSDCSpend =
    event.params.amountsAdded[0] > event.params.amountsAdded[1]
      ? event.params.amountsAdded[0]
      : event.params.amountsAdded[1];
  const lpShareCost = totalUSDCSpend.times(COLLATERAL_SCALE).minus(tokenCost);

  updateUserPositionWithBuy(
    event.params.funder,
    BigInt.fromByteArray(event.address),
    lpShareCost,
    event.params.sharesMinted,
  );
}

export function handleFundingRemoved(event: FPMMFundingRemoved): void {
  //   event FPMMFundingRemoved(
  //     address indexed funder,
  //     uint[] amountsRemoved,
  //     uint collateralRemovedFromFeePool,
  //     uint sharesBurnt
  // );

  // 1. burn LP shares
  // 2. receive USDC
  // 3. receive conditional tokens

  const fpmm = FPMM.load(event.address.toHexString());

  if (fpmm == null) {
    return;
  }
  const conditionId = fpmm.conditionId;
  const condition = Condition.load(conditionId);

  // ensure the condition exists _before_ we parse the sendback
  if (condition == null) {
    return;
  }

  // if no tokens were exchanged, do nothing
  if (
    event.params.amountsRemoved[0].plus(event.params.amountsRemoved[1]).isZero()
  ) {
    return;
  }

  let tokensCost = BigInt.fromI32(0);
  // we consider that the user purchased the received tokens
  // at the market price
  for (let i = 0; i < 2; i++) {
    const positionId = condition.positionIds[i];
    // @ts-expect-error: Cannot find name 'u8'.
    const tokenPrice = computeFpmmPrice(event.params.amountsRemoved, <u8>i);
    const tokenAmount = event.params.amountsRemoved[i];
    const tokenCost = tokenPrice.times(tokenAmount);
    tokensCost = tokensCost.plus(tokenCost);

    updateUserPositionWithBuy(
      event.params.funder,
      positionId,
      tokenCost,
      tokenAmount,
    );
  }

  if (event.params.sharesBurnt.isZero()) {
    return;
  }

  // now we consider selling the LP shares
  // for the collateral removed,
  // _minus_ the cost of the tokens received
  const lpProceeds = event.params.collateralRemovedFromFeePool
    .times(COLLATERAL_SCALE)
    .minus(tokensCost);

  updateUserPositionWithSell(
    event.params.funder,
    BigInt.fromByteArray(event.address),
    lpProceeds,
    event.params.sharesBurnt,
  );
}
