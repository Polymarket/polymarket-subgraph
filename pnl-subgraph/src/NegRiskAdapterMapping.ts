import { BigInt, log } from '@graphprotocol/graph-ts';

import { updateUserPositionWithBuy } from './utils/updateUserPositionWithBuy';
import { updateUserPositionWithSell } from './utils/updateUserPositionWithSell';
import {
  PositionSplit,
  PositionsMerge,
  PositionsConverted,
  MarketPrepared,
  QuestionPrepared,
  PayoutRedemption,
} from './types/NegRiskAdapter/NegRiskAdapter';
import { NegRiskEvent } from './types/schema';
import { loadCondition } from './utils/loadCondition';

import { getNegRiskPositionId } from '../../common';
import {
  COLLATERAL_SCALE,
  FIFTY_CENTS,
  NEG_RISK_EXCHANGE,
} from '../../common/constants';
import { loadOrCreateUserPosition } from './utils/loadOrCreateUserPosition';
import { indexSetContains } from '../../common/utils/indexSetContains';
import {
  getPositionCost,
  releasePositionCost,
  trackedAmount,
} from './utils/positionAccounting';

// @ts-expect-error Cannot find name 'u8'.
const YES_INDEX: u8 = 0;
// @ts-expect-error Cannot find name 'u8'.
const NO_INDEX: u8 = 1;

// SPLIT
export function handlePositionSplit(event: PositionSplit): void {
  const conditionId = event.params.conditionId;
  const condition = loadCondition(conditionId);
  if (condition == null) {
    // ignore
    return;
  }

  // - don't track splits from the NegRiskExchange
  if (
    [NEG_RISK_EXCHANGE.toHexString()].includes(
      event.params.stakeholder.toHexString(),
    )
  ) {
    return;
  }

  // @ts-expect-error Cannot find name 'u8'.
  let outcomeIndex: u8 = 0;
  for (; outcomeIndex < 2; outcomeIndex++) {
    const positionId = condition.positionIds[outcomeIndex];

    updateUserPositionWithBuy(
      event.params.stakeholder,
      positionId,
      FIFTY_CENTS.times(event.params.amount),
      event.params.amount,
    );
  }
}

// MERGE
export function handlePositionsMerge(event: PositionsMerge): void {
  const conditionId = event.params.conditionId;
  const condition = loadCondition(conditionId);
  if (condition == null) {
    // ignore
    return;
  }

  // - don't track merges from the NegRiskExchange
  if (
    [NEG_RISK_EXCHANGE.toHexString()].includes(
      event.params.stakeholder.toHexString(),
    )
  ) {
    return;
  }

  // @ts-expect-error Cannot find name 'u8'.
  let outcomeIndex: u8 = 0;
  for (; outcomeIndex < 2; outcomeIndex++) {
    const positionId = condition.positionIds[outcomeIndex];

    updateUserPositionWithSell(
      event.params.stakeholder,
      positionId,
      FIFTY_CENTS.times(event.params.amount),
      event.params.amount,
    );
  }
}

// CONVERT
export function handlePositionsConverted(event: PositionsConverted): void {
  const negRiskEvent = NegRiskEvent.load(event.params.marketId.toHexString());
  if (negRiskEvent == null) {
    // ignore
    return;
  }

  const questionCount = negRiskEvent.questionCount;
  const indexSet = event.params.indexSet;
  const amount = event.params.amount;
  if (indexSet.isZero() || amount.isZero()) {
    return;
  }

  let noCount = 0;
  let noCost = BigInt.zero();
  const yesIds: BigInt[] = [];

  for (let i = 0; i < questionCount; i++) {
    // @ts-expect-error Cannot find name 'u8'.
    const questionIndex = <u8>i;
    if (!indexSetContains(indexSet, questionIndex)) {
      yesIds.push(
        getNegRiskPositionId(event.params.marketId, questionIndex, YES_INDEX),
      );
      continue;
    }

    noCount++;
    const positionId = getNegRiskPositionId(
      event.params.marketId,
      questionIndex,
      NO_INDEX,
    );
    const position = loadOrCreateUserPosition(
      event.params.stakeholder,
      positionId,
    );
    const tracked = trackedAmount(position, amount);
    // Preserve imputation for shares received outside the tracked history.
    // A flat row keeps its last displayed average for this fallback.
    if (amount.gt(tracked)) {
      const missing = amount.minus(tracked);
      const imputed = tracked.isZero()
        ? position.avgPrice.times(missing)
        : getPositionCost(position).times(missing).div(position.amount);
      noCost = noCost.plus(imputed);
    }
    noCost = noCost.plus(releasePositionCost(position, tracked));
    position.save();
  }

  if (yesIds.length == 0 || noCount == 0) {
    return;
  }

  // Keep the existing gross conversion allocation. A signed remainder goes
  // to the final YES leg so the resulting basis sums to the entire pool.
  const refund = amount
    .times(BigInt.fromI32(noCount - 1))
    .times(COLLATERAL_SCALE);
  let remaining = noCost.minus(refund);
  const equalCost = remaining.div(BigInt.fromI32(yesIds.length));
  for (let i = 0; i < yesIds.length; i++) {
    const cost = i == yesIds.length - 1 ? remaining : equalCost;
    updateUserPositionWithBuy(
      event.params.stakeholder,
      yesIds[i],
      cost,
      amount,
    );
    remaining = remaining.minus(cost);
  }
}

// REDEEM
export function handlePayoutRedemption(event: PayoutRedemption): void {
  const conditionId = event.params.conditionId;
  const condition = loadCondition(conditionId);
  if (condition == null) {
    // ignore
    return;
  }

  if (condition.payoutDenominator == BigInt.zero()) {
    log.error('Failed to update market positions: payoutDenominator is 0', []);
    return;
  }

  const payoutNumerators = condition.payoutNumerators;
  const payoutDenominator = condition.payoutDenominator;

  // @ts-expect-error Cannot find name 'u8'.
  let outcomeIndex: u8 = 0;
  for (; outcomeIndex < 2; outcomeIndex++) {
    const positionId = condition.positionIds[outcomeIndex];

    const amount = event.params.amounts[outcomeIndex];
    const payout = amount
      .times(payoutNumerators[outcomeIndex])
      .div(payoutDenominator);
    updateUserPositionWithSell(
      event.params.redeemer,
      positionId,
      payout.times(COLLATERAL_SCALE),
      amount,
    );
  }
}

// MARKET PREPARED
export function handleMarketPrepared(event: MarketPrepared): void {
  const negRiskEvent = new NegRiskEvent(event.params.marketId.toHexString());
  negRiskEvent.questionCount = 0;
  negRiskEvent.save();
}

// QUESTION PREPARED
export function handleQuestionPrepared(event: QuestionPrepared): void {
  const negRiskEvent = NegRiskEvent.load(event.params.marketId.toHexString());
  if (negRiskEvent == null) {
    return;
  }

  negRiskEvent.questionCount += 1;
  negRiskEvent.save();
}
