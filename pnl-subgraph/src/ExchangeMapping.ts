import { OrderFilled } from './types/Exchange/Exchange';

import { parseOrderFilled } from './utils/parseOrderFilled';
import { updateUserPositionWithBuy } from './utils/updateUserPositionWithBuy';
import { updateUserPositionWithSell } from './utils/updateUserPositionWithSell';

import { COLLATERAL_SCALE, TradeType } from '../../common/constants';

/**
 * Handles individual OrderFilled events
event OrderFilled(
    bytes32 indexed orderHash,
    address indexed maker,
    address indexed taker,
    uint256 makerAssetId,
    uint256 takerAssetId,
    uint256 makerAmountFilled,
    uint256 takerAmountFilled,
    uint256 fee
);
 * @param event
 */
export function handleOrderFilled(event: OrderFilled): void {
  const order = parseOrderFilled(event);

  // Preserve the existing gross OrderFilled convention. The quote is already
  // collateral; rounding it to a unit price would discard paid cash.
  const quoteScaled = order.quoteAmount.times(COLLATERAL_SCALE);

  if (order.side == TradeType.BUY) {
    updateUserPositionWithBuy(
      order.account,
      order.positionId,
      quoteScaled,
      order.baseAmount,
    );
  } else {
    updateUserPositionWithSell(
      order.account,
      order.positionId,
      quoteScaled,
      order.baseAmount,
    );
  }
}
