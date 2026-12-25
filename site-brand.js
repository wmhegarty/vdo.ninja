// Shows the name and logo from brand/brand.js wherever a page has an element with the class "site-brand".
// A page with the class "site-brand-title" on its <html> also gets the name in its title.
(function () {
	var brand = window.siteBrand || {};
	var folder = document.currentScript.src.replace(/[^\/]*$/, "") + "brand/";
	var name = brand.name || location.hostname;
	var nameEnd = brand.name ? brand.nameEnd || "" : "";

	function showBrand() {
		[].forEach.call(document.querySelectorAll(".site-brand"), function (place) {
			var text = document.createElement("span");
			var end = document.createElement("b");
			if (brand.logo) {
				var logo = document.createElement("img");
				logo.src = folder + brand.logo;
				logo.alt = "";
				place.appendChild(logo);
			}
			text.textContent = name;
			end.textContent = nameEnd;
			text.appendChild(end);
			place.appendChild(text);
		});
		[].forEach.call(document.querySelectorAll(".site-source-code"), function (link) {
			link.href = brand.sourceCode || link.href;
		});
		if (document.documentElement.classList.contains("site-brand-title")) {
			document.title += " - " + name + nameEnd;
		}
		if (brand.icon && !/[?&]favicon(=|&|$)/.test(location.search)) {
			var icons = document.querySelectorAll('link[rel="icon"]');
			if (!icons.length) {
				icons = [document.head.appendChild(document.createElement("link"))];
				icons[0].rel = "icon";
			}
			[].forEach.call(icons, function (icon) {
				icon.removeAttribute("type");
				icon.removeAttribute("sizes");
				icon.href = folder + brand.icon;
			});
		}
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", showBrand);
	} else {
		showBrand();
	}
})();
