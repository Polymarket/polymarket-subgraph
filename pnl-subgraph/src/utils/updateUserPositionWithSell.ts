/* eslint-disable @typescript-eslint/ban-types */

import { Address, BigInt } from '@graphprotocol/graph-ts';

import { loadOrCreateUserPosition } from './loadOrCreateUserPosition';

import {
  addRealizedPnl,
  releasePositionCost,
  trackedAmount,
} from './positionAccounting';

const updateUserPositionWithSell = (
  user: Address,
  positionId: BigInt,
  proceedsScaled: BigInt,
  amount: BigInt,
): void => {
  const userPosition = loadOrCreateUserPosition(user, positionId);

  // A sale can include shares acquired outside the tracked event history.
  const disposed = trackedAmount(userPosition, amount);
  if (disposed.gt(BigInt.zero())) {
    const proceeds = proceedsScaled.times(disposed).div(amount);
    const cost = releasePositionCost(userPosition, disposed);
    addRealizedPnl(userPosition, proceeds.minus(cost));
  }
  userPosition.save();
};

export { updateUserPositionWithSell };
