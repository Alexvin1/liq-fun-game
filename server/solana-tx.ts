/**
 * Building the USDC transfer a Solana wallet is asked to sign.
 *
 * **Here and not in the browser**, which is the whole reason this file can
 * exist at all. Deriving associated token accounts needs program-address
 * arithmetic and serialising a transaction needs an exact byte layout; doing
 * either by hand with money on the line is the wrong place to be clever, and
 * `@solana/web3.js` in the bundle would be hundreds of kilobytes against a
 * 82 KB page. On the relay it costs nothing a player pays for.
 *
 * **Nothing here signs.** The transaction goes back unsigned and the wallet
 * signs it, so the rule this project keeps — the server holds no spending key
 * and no code path moves money — is untouched. What we hand over is a
 * proposal: the player's wallet shows it and either signs or refuses.
 *
 * The fee payer is the player, which is also what makes it safe to build:
 * every account that can lose anything is theirs, and the only thing we
 * choose is where the USDC goes and how much.
 */
import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import {
  createAssociatedTokenAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';

/** USDC's decimals, and `TransferChecked` is given them on purpose. */
const USDC_DECIMALS = 6;

/**
 * An unsigned transfer of `amountMicro` USDC from `payer` to `recipient`.
 *
 * Returns base64 of the whole serialised transaction, and `null` when the
 * chain could not be reached — the screen then says so rather than offering a
 * button that cannot work.
 *
 * **One encoding, and briefly there were two.** Phantom's documented injected
 * form asks for `serializeMessage()` rather than the transaction, so this sent
 * both for a version. Measured against a real Phantom, that form is wrong:
 * see the deduction in `wallet.ts`. Nothing wants the bare message, so nothing
 * computes it.
 *
 * `TransferChecked` rather than `Transfer`: it carries the mint and the
 * decimals and the program verifies both, so a wrong token or a
 * misplaced decimal point fails on chain instead of moving the wrong amount.
 */
export async function buildUsdcTransfer(i: {
  rpc: string;
  mint: string;
  payer: string;
  recipient: string;
  amountMicro: number;
}): Promise<string | null> {
  try {
    const connection = new Connection(i.rpc, 'confirmed');
    const mint = new PublicKey(i.mint);
    const payer = new PublicKey(i.payer);
    const recipient = new PublicKey(i.recipient);

    const from = getAssociatedTokenAddressSync(mint, payer);
    const to = getAssociatedTokenAddressSync(mint, recipient);

    const tx = new Transaction();
    /*
     * Our own token account, created by the payer if it is somehow missing.
     *
     * It exists today — money has arrived in it — so this never fires in
     * practice. It is here because a new receiving address would otherwise
     * make the first payment to it fail, and the failure would look like the
     * player's fault.
     */
    if (!(await connection.getAccountInfo(to))) {
      tx.add(createAssociatedTokenAccountInstruction(payer, to, recipient, mint));
    }
    tx.add(createTransferCheckedInstruction(
      from, mint, to, payer, Math.trunc(i.amountMicro), USDC_DECIMALS,
    ));

    tx.feePayer = payer;
    tx.recentBlockhash = (await connection.getLatestBlockhash('confirmed')).blockhash;

    /*
     * Serialised without signatures, because there are none and demanding
     * them is the default. This is the object the wallet is asked to sign.
     */
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString('base64');
  } catch {
    return null;
  }
}
