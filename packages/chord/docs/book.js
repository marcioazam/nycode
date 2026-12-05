// Shared activation script of the Chord book-format docs pages: replays figures
// and wires the step panels of the books under packages/chord/docs/.
(function activate(root) {
	const replay = (f) => {
		f.classList.remove("play");
		void f.getBoundingClientRect();
		f.classList.add("play");
	};
	const io = new IntersectionObserver(
		(es) => {
			for (const e of es)
				if (e.isIntersecting) {
					e.target.classList.add("play");
					io.unobserve(e.target);
				}
		},
		{ threshold: 0.3 },
	);
	root.querySelectorAll(".anim:not(.armed)").forEach((f) => {
		f.classList.add("armed");
		io.observe(f);
		const b = f.querySelector(".replay");
		if (b) b.onclick = () => replay(f);
	});
	root.querySelectorAll(".steps:not(.js)").forEach((s) => {
		s.classList.add("js");
		const ps = [...s.querySelectorAll(":scope>.step-panel")];
		let i = 0;
		const c = s.querySelector(".count"),
			p = s.querySelector(".prev"),
			n = s.querySelector(".next");
		const show = () => {
			ps.forEach((x, j) => x.classList.toggle("on", j === i));
			c.textContent = `${i + 1} / ${ps.length}`;
			p.disabled = i === 0;
			n.disabled = i === ps.length - 1;
			ps[i].querySelectorAll(".anim").forEach(replay);
		};
		p.onclick = () => {
			i--;
			show();
		};
		n.onclick = () => {
			i++;
			show();
		};
		show();
	});
})(document)
