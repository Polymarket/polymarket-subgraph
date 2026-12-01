import { BigInt } from '@graphprotocol/graph-ts';

import { COLLATERAL_SCALE } from '../../../common/constants';
import { UserPosition } from '../types/schema';

// Scaled collateral has six extra decimals beyond the collateral's base unit.
// A quoted price times a raw share amount is already in these units.
export function getPositionCost(position: UserPosition): BigInt {
  const stored = position.costBasisScaled;
  return stored === null ? position.avgPrice.times(position.amount) : stored;
}

export function setPositionCost(position: UserPosition, cost: BigInt): void {
  position.costBasisScaled = cost;
  if (!position.amount.isZero()) {
    position.avgPrice = cost.div(position.amount);
  }
}

export function trackedAmount(position: UserPosition, amount: BigInt): BigInt {
  return amount.gt(position.amount) ? position.amount : amount;
}

// Keep any fractional residual in the remaining position. The last disposal
// always consumes the entire remaining cost, even if that cost is negative.
export function releasePositionCost(
  position: UserPosition,
  amount: BigInt,
): BigInt {
  if (amount.isZero()) {
    return BigInt.zero();
  }
  const cost = getPositionCost(position);
  const released = amount.equals(position.amount)
    ? cost
    : cost.times(amount).div(position.amount);
  position.amount = position.amount.minus(amount);
  setPositionCost(position, cost.minus(released));
  return released;
}

export function addRealizedPnl(position: UserPosition, delta: BigInt): void {
  const stored = position.realizedPnlScaled;
  const prior =
    stored === null ? position.realizedPnl.times(COLLATERAL_SCALE) : stored;
  const accumulated = prior.plus(delta);
  position.realizedPnlScaled = accumulated;
  position.realizedPnl = accumulated.div(COLLATERAL_SCALE);
}
