import { Container } from "@nycode/tui";

/** Draws nothing while `held`: startup holds the chat until the header shows, so a notice posted first does not jump down. */
export class HeldContainer extends Container {
	held = false;
	override render(width: number): readonly string[] {
		return this.held ? [] : super.render(width);
	}
}
