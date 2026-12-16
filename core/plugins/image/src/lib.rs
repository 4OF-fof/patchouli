wit_bindgen::generate!({
    inline: "
        package local:image;

        world image {
            include patchouli:plugin/thumbnail-role@0.23.0;
            include patchouli:plugin/details-role@0.23.0;
            include patchouli:plugin/excerpt-role@0.23.0;
        }
    ",
    path: "../../../sdk/plugin/wit",
    world: "local:image/image",
    generate_all,
});

use exports::patchouli::plugin as role;
use patchouli::plugin::host;
use patchouli::plugin::types::{
    Detail, DetailsResult, ExcerptBudget, ExcerptMedia, ExcerptPart, File, Fit, Media,
    ThumbnailResult,
};

struct Image;

impl role::thumbnail::Guest for Image {
    fn thumbnail(_format: String, f: File, edge: u32) -> Result<Option<ThumbnailResult>, String> {
        let png = host::image_thumbnail(&f, edge)?;
        Ok(Some(ThumbnailResult {
            image: Some(png),
            size: host::image_size(&f),
            fit: Fit::Center,
            media: Some(Media::Image),
        }))
    }
}

impl role::details::Guest for Image {
    fn details(_format: String, f: File) -> Result<DetailsResult, String> {
        let rows = host::image_size(&f)
            .map(|d| Detail {
                label: "解像度".into(),
                value: format!("{} × {}", d.width, d.height),
                filter: None,
            })
            .into_iter()
            .collect();
        Ok(DetailsResult { rows, text: None })
    }
}

impl role::excerpt::Guest for Image {
    fn excerpt(
        _format: String,
        f: File,
        budget: ExcerptBudget,
    ) -> Result<Vec<ExcerptPart>, String> {
        let png = host::image_thumbnail(&f, budget.edge)?;
        Ok(vec![ExcerptPart {
            start: None,
            end: None,
            media: ExcerptMedia::Images(vec![png]),
        }])
    }
}

export!(Image);
