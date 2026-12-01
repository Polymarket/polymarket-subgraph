/* eslint-disable @typescript-eslint/ban-types */

import { Address, BigInt } from '@graphprotocol/graph-ts';

import { loadOrCreateUserPosition } from './loadOrCreateUserPosition';
import { getPositionCost, setPositionCost } from './positionAccounting';

const updateUserPositionWithBuy = (
  user: Address,
  positionId: BigInt,
  costScaled: BigInt,
  amount: BigInt,
): void => {
  const userPosition = loadOrCreateUserPosition(user, positionId);

  if (amount.gt(BigInt.zero())) {
    const newCost = getPositionCost(userPosition).plus(costScaled);
    userPosition.amount = userPosition.amount.plus(amount);
    userPosition.totalBought = userPosition.totalBought.plus(amount);
    setPositionCost(userPosition, newCost);
    userPosition.save();
  }
};

export { updateUserPositionWithBuy };
